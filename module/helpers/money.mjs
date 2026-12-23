import { queuePurchase } from "./merchant-checkout.mjs";
import { Hyp3eLogger } from "./logger.mjs";
import { canStackItems, clearItemContainer } from "./item-stacks.mjs";
import { sendSimpleChat } from "../chat/chat.mjs"
import { SOCKET_NAME, SOCKET_EVENTS } from "./constants.mjs";

function receiveItem(actor, itemData, options = {}) {
    clearItemContainer(itemData);
    return actor.createEmbeddedDocuments("Item", [itemData], { ...options, hyp3eInventoryCopy: true });
}

// Coin value constants (in gp-equivalents)
export const PP_VAL = 5     // Platinum = 1:5 for gold
export const GP_VAL = 1     // Gold is our standard
export const EP_VAL = 0.5   // Electrum is 2:1 for gold
export const SP_VAL = 0.1   // Silver is 10:1 for gold
export const CP_VAL = 0.02  // Copper is 50:1 for gold

// Helper: relative coin values in CP
export const COIN_TO_CP = {
    cp: 1,
    sp: 5,
    ep: 25,
    gp: 50,
    pp: 250
};

/**
 * Parse a monetary value string into a GP value, if possible
 * @param {String} coinString 
 */
export function parseGpValue(coinString) {
    let value = 0.0
    let coin = ""

    // Strip off the coin type, if it exists
    const cleaned = String(coinString).trim();
    const match = cleaned.match(/^([\d,]+(?:\.\d+)?)\s*(pp|gp|ep|sp|cp)$/i);
    if (match) {
        const numeric = match[1].replace(/,/g, "");
        value = parseFloat(numeric);
        coin = match[2].toLowerCase();
    } else {
        const numericFallback = cleaned.replace(/,/g, "");
        value = parseFloat(numericFallback);
        coin = "gp"
    }
    // Were we able to get a numeric value?
    if (isNaN(value)) return null

    // Convert to gp, and return
    let gpValue;
    switch (coin) {
        case "pp": gpValue = Math.round((value * PP_VAL)*100)/100; break;
        case "gp": gpValue = Math.round((value)*100)/100; break;
        case "ep": gpValue = Math.round((value * EP_VAL)*100)/100; break;
        case "sp": gpValue = Math.round((value * SP_VAL)*100)/100; break;
        case "cp": gpValue = Math.round((value * CP_VAL)*100)/100; break;
        default: gpValue = null;
    }
    return gpValue;
}

/**
 * Take any valid number or numeric string and return a pure number
 * @param {*} value 
 * @returns {Number}
 */
export function toNumber(value) {
  if (value == null) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    // Remove commas, currency symbols, and trim spaces
    value = value.replace(/[^0-9.\-]/g, "");
  }
  const n = Number(value);
  return isNaN(n) ? 0 : n;
}

/**
 * Extract and convert the base price of an item to GP.
 */
export function getItemBasePrice(itemData) {
    // Example assumes cost is stored in gp
    return parseGpValue(itemData.system?.cost);
}

/**
 * Convert an actor's money object into a total gold-equivalent amount.
 */
export function getTotalMoney(money) {
    if (!money) return 0;
    return (
        toNumber(money.pp?.value) * PP_VAL +
        toNumber(money.gp?.value) * GP_VAL +
        toNumber(money.ep?.value) * EP_VAL +
        toNumber(money.sp?.value) * SP_VAL +
        toNumber(money.cp?.value) * CP_VAL
    );
}

function purchaseTerms(merchant, item) {
    const price = getItemBasePrice(item);
    const cents = Math.round(price * (merchant.system.sellMultiplier ?? 1) * 100);
    const bundle = Math.max(1, item.system.quantity?.bundle ?? 1);
    if (price === null || !Number.isSafeInteger(cents) || cents < 0 ||
        !item.system.quantity || !Number.isSafeInteger(bundle)) {
        throw Error("This item needs a valid price and quantity before it can be purchased.");
    }
    return { cents, bundle };
}

function purchaseLimit(buyer, merchant, item, { cents, bundle }) {
    const funds = Math.min(Number.MAX_SAFE_INTEGER, Math.round(getTotalMoney(buyer.system.money) * 100));
    const stock = merchant.system.ignoreQty ? Number.MAX_SAFE_INTEGER : item.system.quantity.value;
    const affordable = cents ? Math.floor(funds / cents) : Number.MAX_SAFE_INTEGER;
    return Math.min(Math.floor(stock / bundle), affordable);
}

function purseChanges(money) {
    return Object.fromEntries(Object.entries(money).map(([coin, amount]) =>
        [`system.money.${coin}.value`, String(amount.value)]));
}

// Foundry hooks can cancel a write without throwing. Record only fields that
// actually changed, and only reverse a field while it still holds our value.
async function writePurchaseFields(doc, changes, undo) {
    const read = key => foundry.utils.getProperty(doc, key);
    const entries = Object.entries(changes).filter(([key, value]) => read(key) !== value);
    if (!entries.length) return;
    const before = Object.fromEntries(entries.map(([key]) => [key, read(key)]));
    try {
        await doc.update(Object.fromEntries(entries));
    } finally {
        const applied = entries.filter(([key, value]) => read(key) === value);
        if (applied.length) undo.push(async () => {
            const reversible = applied.filter(([key, value]) => read(key) === value);
            if (reversible.length) await doc.update(Object.fromEntries(reversible.map(([key]) => [key, before[key]])));
            if (!applied.every(([key]) => read(key) === before[key])) throw Error("Could not restore " + doc.name);
        });
    }
    if (!entries.every(([key, value]) => read(key) === value)) throw Error("Foundry blocked an inventory or coin change.");
}

async function completePurchase(buyer, merchant, itemId, qty, quote) {
    const item = merchant?.items.get(itemId);
    if (!buyer || !item) throw Error("The buyer or item is no longer available.");
    const terms = purchaseTerms(merchant, item);
    if (terms.cents !== quote.cents || terms.bundle !== quote.bundle) {
        throw Error("The price or bundle size changed. Please check the new offer.");
    }
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > purchaseLimit(buyer, merchant, item, terms)) {
        throw Error("There is no longer enough stock or money for this purchase.");
    }
    const units = qty * terms.bundle;
    const cost = Math.round(qty * terms.cents / 2) * CP_VAL;
    const undo = [];
    try {
        if (!merchant.system.ignoreQty) {
            await writePurchaseFields(item, { "system.quantity.value": item.system.quantity.value - units }, undo);
        }
        if (cost) {
            const debit = adjustedPurse(buyer, -cost);
            if (!debit) throw Error("The buyer can no longer afford this purchase.");
            await writePurchaseFields(buyer, purseChanges(debit), undo);
            await writePurchaseFields(merchant, purseChanges(adjustedPurse(merchant, cost)), undo);
        }
        const existing = buyer.items.find(i => !["armor", "shield", "weapon"].includes(i.type) && canStackItems(i, item));
        if (existing) {
            const { value, max } = existing.system.quantity;
            await writePurchaseFields(existing, {
                "system.quantity.value": toNumber(value) + units,
                "system.quantity.max": max === null ? null : toNumber(max) + units
            }, undo);
        } else {
            const copy = item.toObject();
            copy._id = foundry.utils.randomID();
            Object.assign(copy.system.quantity, { value: units, max: item.system.quantity.max === null ? null : units });
            // Remember this delivery even if a hook changes its quantity or a write throws.
            undo.push(async () => {
                const delivered = buyer.items.get(copy._id);
                if (!delivered) return;
                await delivered.delete();
                if (buyer.items.has(copy._id)) throw Error("Could not remove the incomplete delivery.");
            });
            await receiveItem(buyer, copy, { keepId: true });
            if (buyer.items.get(copy._id)?.system.quantity.value !== units) {
                throw Error("Foundry did not deliver the requested quantity.");
            }
        }
    } catch (error) {
        const failures = [];
        for (const restore of undo.reverse()) {
            try { await restore(); } catch (cause) { failures.push(cause); }
        }
        if (failures.length) {
            console.error("hyp3e | Merchant purchase recovery", error, failures);
            throw Error("The purchase was interrupted. Check both inventories and coin balances before retrying.");
        }
        throw error;
    }
    const message = `${buyer.displayName} buys ${units} ${item.name} for ${cost.toFixed(2)} gp from ${merchant.displayName}.`;
    sendSimpleChat(buyer, "", message);
    ui.notifications.info(message);
}

/** Buy units or whole bundles at the price shown, using the current stock and purses. */
export async function buyFromMerchant(buyer, merchant, item) {
    try {
        const quote = purchaseTerms(merchant, item);
        const maxQty = purchaseLimit(buyer, merchant, item, quote);
        if (maxQty < 1) return ui.notifications.warn("There is not enough stock or money for one purchase.");
        const label = quote.bundle > 1 ? `bundles of ${quote.bundle}` : "units";
        const total = qty => (Math.round(qty * quote.cents / 2) * CP_VAL).toFixed(2);
        const qty = await Dialog.prompt({
            title: `${item.name} Purchase Quantity`,
            content: `<p>Price per ${quote.bundle > 1 ? "bundle" : "unit"}: ${(quote.cents / 100).toFixed(2)} gp</p>
                <label>How many ${label} to buy? (Max: ${maxQty})
                    <input type="number" id="qty" min="1" max="${maxQty}" value="1">
                </label><p id="total">Total: ${total(1)} gp</p>`,
            label: "Buy",
            callback: html => Number(html.find("#qty").val()),
            rejectClose: false,
            render: html => {
                const input = html.find("#qty");
                input.on("input", () => html.find("#total").text(`Total: ${total(Number(input.val()))} gp`));
                input.focus();
            }
        });
        if (qty == null || qty === false) return;
        if (!Number.isSafeInteger(qty) || qty < 1 || qty > maxQty) return ui.notifications.warn("Choose a quantity within the displayed limit.");
        await queuePurchase(() => completePurchase(fromUuidSync(buyer.uuid), fromUuidSync(merchant.uuid), item.id, qty, quote));
    } catch (error) {
        ui.notifications.warn(`Purchase did not complete. ${error.message}`);
    }
}

/**
 * Handle selling an item to a merchant-actor
 * @param {*} buyer 
 * @param {*} merchant 
 * @param {*} item 
 * @returns 
 */
export async function sellToMerchant(merchant, seller, item) {
    const itemData = item.toObject();
    const basePrice = getItemBasePrice(itemData);
    const itemName = itemData.name;
    const buyMult = parseFloat(merchant.system?.buyMultiplier) ?? 1.0;
    // Final price is rounded to the nearest .01, or half a copper piece
    const buyPrice = Math.round(basePrice * buyMult * 100)/100;
    Hyp3eLogger.info("sellToMerchant", `Merchant's buying price in gp:`, buyPrice)

    let rawQty = toNumber(item.system.quantity?.value) ?? 1;
    let sellerQty = rawQty;
    // Is the item sold in bundles?
    let bundleAmt = "units";
    if (item.system.quantity?.bundle && item.system.quantity.bundle > 1) {
      bundleAmt = `bundles of ${item.system.quantity.bundle}`;
      sellerQty = Math.floor(sellerQty / item.system.quantity.bundle);
    }
    Hyp3eLogger.info("sellToMerchant", `Seller's quantity of ${itemName}: ${sellerQty} ${bundleAmt}`);

    if (sellerQty <= 0) {
      if (item.system.quantity?.bundle && item.system.quantity.bundle > 1) {
        return ui.notifications.warn(`${seller.displayName} does not have a full bundle of ${itemName} to sell!`);
      } else {
        return ui.notifications.warn(`${seller.displayName} has no ${itemName} to sell!`);
      }
    }

    const merchantFunds = getTotalMoney(merchant.system.money);
    Hyp3eLogger.info("sellToMerchant", `Merchant's available funds in gp:`, merchantFunds)

    // Handle max purchase qty based on seller qty and merchant wealth
    let maxQty = Math.min(sellerQty, Math.floor(merchantFunds / buyPrice));

    // Sanity check affordability before prompting for quantity
    if (maxQty <= 0) {
      return ui.notifications.warn(`${merchant.displayName} cannot afford ${buyPrice} gp.`);
    }

    const qty = await Dialog.prompt({
        title: `${itemName} Sell Quantity`,
        content: `
            <p>${seller.displayName} has <strong>${sellerQty}</strong> ${item.name}(s) to sell at <strong>${buyPrice}</strong> gp each.</p>
            <p>
                <label>How many ${bundleAmt} to sell? (Max: ${maxQty})</label>
                <input type="number" id="qty" min="1" max="${maxQty}" value="1" 
                    style="width:80px; text-align: center;">
            </p>
            <p id="total" style="font-weight:bold;">Total: ${buyPrice.toFixed(2)} gp</p>
        `,
        label: "Sell",
        callback: html => {
            const val = parseInt(html.find("#qty").val() ?? "1");
            if (isNaN(val) || val < 0) return 0;
            return Math.clamp(val, 1, maxQty);
        },
        rejectClose: false,
        render: html => {
            const $input = html.find("#qty");
            const $total = html.find("#total");
            const updateTotal = () => {
                const val = Number($input.val());
                const qty = Math.clamp(Math.floor(val || 1), 1, maxQty);
                const total = Math.round(qty * buyPrice * 100) / 100;
                $total.text(`Total: ${total.toFixed(2)} gp`);
            };
            $input.on("input", updateTotal);
            $input.focus();
        }
    });
    if (!qty) return;
    Hyp3eLogger.info("sellToMerchant", `Quantity to sell: ${qty} ${bundleAmt}`);

    const totalPrice = Math.round(buyPrice * qty * 100) / 100;

    // Check again whether the merchant can afford this item at this qty
    if (merchantFunds < totalPrice) {
        return ui.notifications.warn(`${merchant.displayName} cannot afford ${totalPrice} gp!`);
    }

    // Update money for buyer & seller
    await adjustMoney(seller, totalPrice);
    await adjustMoney(merchant, -totalPrice);

    // Adjust the seller's qty on hand
    let newSellerQty = 0;
    if (item.system.quantity?.bundle && item.system.quantity.bundle > 1) {
        // For bundled items, reduce qty based on number of bundles sold
        const unitsSold = qty * item.system.quantity.bundle;
        newSellerQty = Math.ceil(rawQty - unitsSold, 0);
    } else {
        // Normal unbundled item
        newSellerQty = Math.ceil(rawQty - qty, 0);
    }
    if (newSellerQty <= 0) {
        await item.delete(); // Seller sold it all
    } else {
        await item.update({ "system.quantity.value": newSellerQty, "system.quantity.max": newSellerQty });
    }

    const existing = merchant.items.find(i => canStackItems(i, item));

    // Add to merchant's existing qty or create new
    let bundlesOf = "";
    if (existing) {
        let newQty = 0;
        if (item.system.quantity.bundle && item.system.quantity.bundle > 1) {
            // For bundled items, increase qty based on number of bundles bought
            bundlesOf = `bundle(s) of ${item.system.quantity.bundle}`;
            const unitsBought = qty * item.system.quantity.bundle;
            newQty = toNumber(existing.system.quantity.value) + unitsBought;
        } else {
            newQty = toNumber(existing.system.quantity.value) + qty;
        }
        await existing.update({ "system.quantity.value": newQty, "system.quantity.max": newQty });

        const message = `${merchant.displayName} buys ${qty} ${bundlesOf} ${item.name}(s) for ${totalPrice} gp (now owns ${newQty}).`;
        sendSimpleChat(merchant, "", message);
        ui.notifications.info(message);

    } else {
        if (item.system.quantity.bundle && item.system.quantity.bundle > 1) {
            // For bundled items, set qty based on number of bundles bought
            bundlesOf = `bundles of ${item.system.quantity.bundle}`;
            const unitsBought = qty * item.system.quantity.bundle;
            itemData.system.quantity.value = unitsBought;
            itemData.system.quantity.max = unitsBought;
        } else {
            // Normal unbundled item
            itemData.system.quantity.value = qty;
            itemData.system.quantity.max = qty;
        }
        await receiveItem(merchant, itemData);

        const message = `${merchant.displayName} buys ${qty} ${bundlesOf} ${item.name}(s) for ${totalPrice} gp from ${seller.displayName}.`;
        sendSimpleChat(merchant, "", message);
        ui.notifications.info(message);

    }
}

/**
 * Adjusts an actor's money by a given amount (in gp-equivalent), spending smallest denominations first.
 * Handles proper denomination exchange and change-making.
 * Negative cost = spend money
 * Positive cost = gain money
 * @param {Actor} actor - Buyer
 * @param {number} cost - Total cost in gp
 */
export async function adjustMoney(actor, cost) {
    // Exit early if cost = 0, which shouldn't happen if items are setup correctly
    if (cost === 0) return true;

    const money = adjustedPurse(actor, cost);
    if (!money) {
        ui.notifications.warn(`${actor.displayName} cannot afford ${Math.abs(cost)} gp!`);
        return false;
    }
    await actor.update({ "system.money": money });
    return true;
}

function adjustedPurse(actor, cost) {
    // Clone the actor's money so we can work with it
    const money = foundry.utils.duplicate(actor.system.money);

    // Convert all holdings to copper for internal math
    const totalCp = Object.entries(money).reduce(
        (sum, [k, v]) => sum + (toNumber(v.value)) * COIN_TO_CP[k], 0
    );
    Hyp3eLogger.info("adjustMoney", `${actor.displayName} has ${totalCp} cp value in coin.`);

    // NOTE: 'cost' in gp may be a decimal number, not just an integer!
    //  But it must be an integer when converted to cp.
    const costCp = Math.round(cost / CP_VAL); // convert gp → cp (1 gp = 50 cp)
    const absCostCp = Math.abs(costCp);
    Hyp3eLogger.info("adjustMoney", `Item cost in cp: ${absCostCp}`);

    // Easy case: adding income to the seller, and exit here
    if (cost > 0) {
        // Convert the purchase cp value to distributed coin, and add to the seller's purse
        const newMoney = distributeCopperToCoins(costCp);
        Hyp3eLogger.info("adjustMoney", `Adding coins to seller's purse:`, newMoney);
        return mergeStructuredMoney(money, newMoney);
    }

    // Ensure affordability for negative cost (spending)
    if (cost < 0 && absCostCp > totalCp) {
        return null;
    }

    // Spending money: smallest denominations first
    let accumulator = 0;
    const coins = ["cp", "sp", "ep", "gp", "pp"];
    const coinsUsed = [];

    // Zero out coins as we accumulate value toward the cost
    for (let c of coins) {
        accumulator += (toNumber(money[c].value)) * COIN_TO_CP[c];
        Hyp3eLogger.info("adjustMoney", `Converted ${c} to copper piece value: ${(toNumber(money[c].value)) * COIN_TO_CP[c]}`);
        money[c].value = 0;
        coinsUsed.push(c);
        if (accumulator >= absCostCp) break;
    }
    Hyp3eLogger.info("adjustMoney", `Coins used:`, coinsUsed);

    // Subtract the cost
    let changeCp = accumulator - absCostCp;
    Hyp3eLogger.info("adjustMoney", `Remaining cp after purchase: ${changeCp}`);

    // Redistribute change only among the used denominations
    const redistributed = distributeChangeToCoins(changeCp, coinsUsed);
    Hyp3eLogger.info("adjustMoney", `Buyer's localized change returned in same denominations:`, redistributed);

    // Merge redistributed change into cleared money object
    for (let c of coins) {
        money[c].value = toNumber(money[c].value) + redistributed[c].value;
    }

    return money;
}

/**
 * Distribute change (in copper) back to the payer using the same denominations that were spent.
 * This assumes coins were cleared starting from smallest → largest.
 */
export function distributeChangeToCoins(changeCp, coinsUsed) {
    const result = { cp:{value:0}, sp:{value:0}, ep:{value:0}, gp:{value:0}, pp:{value:0} };

    // Work backward from the last denomination used to pay
    for (let i = coinsUsed.length - 1; i >= 0; i--) {
        const c = coinsUsed[i];
        const coinValue = COIN_TO_CP[c];
        result[c].value = Math.floor(changeCp / coinValue);
        changeCp = changeCp % coinValue;
        if (changeCp <= 0) break;
    }

    // Any leftover rounding cp (should be zero) goes to cp
    if (changeCp > 0) result.cp.value += changeCp;

    return result;
}

/**
 * Distribute a copper total into the optimal mix of coins, favoring gold as the standard.
 * Returns a money object matching the format used by characters and merchants.
 */
export function distributeCopperToCoins(totalCp) {
    const result = {
        cp: { value: 0 },
        sp: { value: 0 },
        ep: { value: 0 },
        gp: { value: 0 },
        pp: { value: 0 }
    };

    // const coins = ["pp", "gp", "ep", "sp", "cp"];
    const coins = ["gp", "ep", "sp", "cp"];
    let remaining = totalCp;
    const PP_CAP = 0.1;

    // Process coins from highest to lowest value.
    //  Platinum is capped at 10% of total; gold absorbs the rest of the high-value share.
    for (let c of coins) {
        const coinValue = COIN_TO_CP[c];
        if (c === "pp") {
            // We could make this 10% cap a config option...
            const maxPlatinumInCp = Math.floor(totalCp * PP_CAP);
            const availableForPlatinum = Math.min(remaining, maxPlatinumInCp);

            result[c].value = Math.floor(availableForPlatinum / coinValue);
            remaining -= result[c].value * coinValue;
        } else {
            result[c].value = Math.floor(remaining / coinValue);
            remaining = remaining % coinValue;
        }
    }

    return result;
}

/**
 * Safely merge two structured money objects (e.g. from Foundry actor.system.money).
 * Does not mutate inputs.
 */
export function mergeStructuredMoney(a, b) {
    const allKeys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const merged = {};

    for (const k of allKeys) {
        const aVal = toNumber(a[k]?.value);
        const bVal = toNumber(b[k]?.value);
        merged[k] = { value: aVal + bVal };
    }

    return merged;
}

/**
 * Handle transferring an item from another actor - like a treasure hoard
 * @param {*} recipient 
 * @param {*} giver 
 * @param {*} item 
 * @returns 
 */
export async function transferFromActor(recipient, giver, item) {
  const itemData = item.toObject();
  const itemName = itemData.name;
  const giverQty = toNumber(item.system.quantity?.value) ?? 1;

  // Handle max transfer qty based on giver qty on hand
  if (giverQty <= 0) {
    const msg = `${giver.displayName} has no ${itemName} in inventory.`;
    Hyp3eLogger.warn("transferFromActor", msg);
    return ui.notifications.warn(msg);
  }
  let maxQty = giverQty;
  let bundleAmt = "";
  // Is the item sold in bundles?
  const isBundled = (item.system.quantity?.bundle && item.system.quantity.bundle > 1) ? true : false;
  if (isBundled) {
    bundleAmt = `bundles of ${item.system.quantity.bundle}`;
    maxQty = Math.floor(giverQty / item.system.quantity.bundle);
  }

  if (maxQty <= 0) {
    if (isBundled) {
      const msg = `${giver.displayName} does not have a full bundle of ${itemName} to transfer.`;
      Hyp3eLogger.warn("transferFromActor", msg);
      return ui.notifications.warn(msg);
    } else {
      const msg = `${giver.displayName} has no ${itemName} to transfer.`;
      Hyp3eLogger.warn("transferFromActor", msg);
      return ui.notifications.warn(msg);
    }
  }

  // Prompt for quantity to transfer
  const qty = await Dialog.prompt({
    title: `${itemName} Transfer Quantity`,
    content: `
      <p>${giver.displayName} has <strong>${giverQty}</strong> ${item.name}(s).</p>
      <p>
        <label>How many ${bundleAmt} to transfer? (Max: ${maxQty})</label>
        <input type="number" id="qty" min="1" max="${maxQty}" value="1" 
          style="width:80px; text-align: center;">
      </p>
    `,
    label: "Transfer",
    callback: html => {
      const val = parseInt(html.find("#qty").val() ?? "1");
      if (isNaN(val) || val < 0) return 0;
      return Math.clamp(val, 1, maxQty);
    },
    rejectClose: false,
    render: html => {
      const $input = html.find("#qty");
      $input.focus();
    }
  });
  if (!qty) return;

  // Adjust the giver's qty on hand
  let newGiverQty = 0;
  if (isBundled) {
    // For bundled items, reduce qty based on number of bundles transferred
    const unitsTransferred = qty * item.system.quantity.bundle;
    newGiverQty = Math.ceil(giverQty - unitsTransferred, 0);
  } else {
    newGiverQty = Math.ceil(giverQty - qty, 0);
  }
  if (newGiverQty <= 0 && giver.type !== "merchant") { // Non-merchant giver transferred it all
    if (giver.isOwner) {
      await item.delete();
    } else {
      const msg = `Requesting GM to delete giver's ${itemName} since all were transferred.`;
      Hyp3eLogger.info("transferFromActor", msg);
      // Send a socket request to the GM to update the item on behalf of the user
      await game.socket.emit(SOCKET_NAME, {
        type: SOCKET_EVENTS.DELETE_ITEM,
        itemId: item.id,
        actorId: giver.id
      });
    }
  } else {  // Giver still has some left, update qty (and merchants keep 0 qty items in inventory)
    if (giver.isOwner) {
      const msg = `Adjusting giver's quantity of ${itemName} to ${newGiverQty}.`;
      Hyp3eLogger.info("transferFromActor", msg);
      await item.update({ "system.quantity.value": newGiverQty });
    } else {
      const msg = `Requesting GM to adjust giver's quantity of ${itemName} to ${newGiverQty}.`;
      Hyp3eLogger.info("transferFromActor", msg);
      // Send a socket request to the GM to update the item on behalf of the user
      await game.socket.emit(SOCKET_NAME, {
        type: SOCKET_EVENTS.UPDATE_ITEM_QTY,
        itemId: item.id,
        actorId: giver.id,
        newQuantity: newGiverQty
      });
    }
  }

  // Transferred armor, shields and weapons are delivered individually.
  const existing = recipient.items.find(i =>
    !['armor','shield','weapon'].includes(i.type) && canStackItems(i, item)
  );

  // Add to recipient's existing qty or create new
  if (existing) {
    let newQty = 0;
    let bundlesOf = "";
    if (isBundled) {
      // For bundled items, increase qty based on number of bundles transferred
      bundlesOf = `bundle(s) of ${item.system.quantity.bundle}`;
      const unitsReceived = qty * item.system.quantity.bundle;
      newQty = toNumber(existing.system.quantity.value) + unitsReceived;
    } else {
      newQty = toNumber(existing.system.quantity.value) + qty;
    }
    // Does the user have permission to update the actor/item?
    if (recipient.isOwner) {
      const msg = `Adjusting recipient's quantity of ${itemName} to ${newQty}.`;
      Hyp3eLogger.info("transferFromActor", msg);
      await existing.update({ "system.quantity.value": newQty, "system.quantity.max": newQty });
    } else {
      const msg = `Requesting GM to update recipient's quantity of ${itemName} to ${newQty}.`;
      Hyp3eLogger.info("transferFromActor", msg);
      // Send a socket request to the GM to update the item on behalf of the user
      await game.socket.emit(SOCKET_NAME, {
        type: SOCKET_EVENTS.UPDATE_ITEM_QTY,
        itemId: existing.id,
        actorId: recipient.id,
        newQuantity: newQty
      });
    }

    const message = `${recipient.displayName} takes ${qty} ${bundlesOf} ${item.name}(s) (now owns ${newQty}).`;
    sendSimpleChat(recipient, "", message);
    ui.notifications.info(message);

  } else {
    let bundlesOf = "";
    if (isBundled) {
      // For bundled items, set qty based on number of bundles transferred
      bundlesOf = `bundles of ${item.system.quantity.bundle}`;
      const unitsReceived = qty * item.system.quantity.bundle;
      itemData.system.quantity.value = unitsReceived;
      itemData.system.quantity.max = unitsReceived;
    } else {
      // Normal unbundled item
      itemData.system.quantity.value = qty;
      itemData.system.quantity.max = qty;
    }
    // Does the user have permission to create a child doc on the actor?
    if (recipient.isOwner) {
      const msg = `Creating new item for recipient: ${itemName} with quantity ${itemData.system.quantity.value}.`;
      Hyp3eLogger.info("transferFromActor", msg, itemData);
      await receiveItem(recipient, itemData);
    } else {
      const msg = `Requesting GM to create new item for recipient: ${itemName} with quantity ${itemData.system.quantity.value}.`;
      Hyp3eLogger.info("transferFromActor", msg, itemData);
      // Send a socket request to the GM to create the item on behalf of the user
      clearItemContainer(itemData);
      await game.socket.emit(SOCKET_NAME, {
        type: SOCKET_EVENTS.CREATE_CHILD_DOC,
        actorId: recipient.id,
        childType: "Item",
        childData: itemData,
        hyp3eInventoryCopy: true
      });
    }

    const message = `${recipient.displayName} takes ${qty} ${bundlesOf} ${item.name}(s) from ${giver.displayName}.`;
    sendSimpleChat(recipient, "", message);
    ui.notifications.info(message);
  }
}

/**
 * Handle transferring coin from another actor
 * @param {*} recipient 
 * @param {*} giver 
 * @param {*} currency 
 * @returns 
 */
export async function transferCoinFromActor(recipient, giver, currency) {
  const coinLabel = currency.toUpperCase();
  const coin = giver.system.money[currency];
  if (!coin) {
    const msg = `${giver.displayName} has no ${coinLabel}.`;
    Hyp3eLogger.warn("transferCoinFromActor", msg);
    return;
  }
  let giverAmount = toNumber(coin.value);

  // Prompt for amount to transfer
  const amount = await Dialog.prompt({
    title: `${coinLabel} Transfer Amount`,
    content: `
      <p>${giver.displayName} has <strong>${giverAmount}</strong> ${coinLabel}.</p>
      <p>
        <label>How many ${coinLabel} to transfer? (Max: ${giverAmount})</label>
        <input type="number" id="amount" min="1" max="${giverAmount}" value="1" 
          style="width:80px; text-align: center;">
      </p>
    `,
    label: "Transfer",
    callback: html => {
      const val = parseInt(html.find("#amount").val() ?? "1");
      if (isNaN(val) || val < 0) return 0;
      return Math.clamp(val, 1, giverAmount);
    },
    rejectClose: false,
    render: html => {
      const $input = html.find("#amount");
      $input.focus();
    }
  });
  if (!amount) return;

  // Adjust the giver's coin amount
  const fromMoney = foundry.utils.deepClone(giver.system.money);
  const fromCoin = toNumber(fromMoney[currency].value);
  fromMoney[currency].value = fromCoin - amount;
  await giver.update({ 'system.money': fromMoney });

  // Add to the recipient's coin amount
  const toMoney = foundry.utils.deepClone(recipient.system.money);
  const toCoin = toNumber(toMoney[currency]?.value) || 0;
  toMoney[currency].value = toCoin + amount;
  await recipient.update({ 'system.money': toMoney });

  const message = `${amount} ${coinLabel} transferred from ${giver.displayName} to ${recipient.displayName}.`;
  sendSimpleChat(recipient, "", message);
  ui.notifications.info(message);
}
