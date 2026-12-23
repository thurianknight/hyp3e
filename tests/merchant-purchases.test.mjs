import assert from "node:assert/strict";
import test from "node:test";

const getProperty = (obj, path) => path.split(".").reduce((value, key) => value?.[key], obj);
globalThis.Actor = class {};
globalThis.Item = class {};
globalThis.foundry = { utils: { duplicate: structuredClone, deepClone: structuredClone, getProperty, randomID: () => "delivery" },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: cls => cls } } };
const user = { id: "gm" };
globalThis.game = { settings: { get: () => 99 }, user, users: { activeGM: user } };
globalThis.ui = { notifications: { warn() {}, error() {}, info() {} } };
globalThis.ChatMessage = { getSpeaker: () => ({}), create() {} };
Math.clamp ??= (n, low, high) => Math.min(high, Math.max(n, low));
const { buyFromMerchant } = await import("../module/helpers/money.mjs");

function fixture({ stock = 10, bundle = 10, price = "1 gp", ignoreQty = false, buyerGp = 10 } = {}) {
  const documents = new Map();
  globalThis.fromUuidSync = uuid => documents.get(uuid);
  function document(id, system) {
    const doc = { id, uuid: id, system, name: id, displayName: id, async update(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split(".");
        const field = parts.pop();
        const target = parts.reduce((obj, path) => obj[path], this);
        target[field] = structuredClone(value);
      }
      return this;
    }};
    documents.set(id, doc);
    return doc;
  }
  function actor(id, gp) {
    const money = Object.fromEntries(["gp", "sp", "cp", "ep", "pp"].map(c => [c, { value: String(c === "gp" ? gp : 0) }]));
    const actor = document(id, { money });
    actor.items = new Map();
    actor.items.find = fn => Array.from(actor.items.values()).find(fn);
    actor.createEmbeddedDocuments = async (_type, [data]) => {
      const item = document(data._id ?? "delivery", structuredClone(data.system));
      Object.assign(item, { name: data.name, type: data.type, parent: actor });
      item.delete = async () => actor.items.delete(item.id);
      actor.items.set(item.id, item);
      return [item];
    };
    return actor;
  }
  const buyer = actor("buyer", buyerGp), merchant = actor("shop", 0);
  Object.assign(merchant.system, { sellMultiplier: 1, ignoreQty });
  const stockItem = document("stock", { quantity: { value: stock, max: stock, bundle }, cost: price });
  Object.assign(stockItem, { type: "item", name: "Arrows", parent: merchant,
    toObject() { return { name: this.name, type: this.type, system: structuredClone(this.system) }; } });
  merchant.items.set(stockItem.id, stockItem);
  let limit;
  function prompt(n, change = () => {}) {
    globalThis.Dialog = { async prompt(config) {
      limit = Number(/max="([^"]+)"/.exec(config.content)?.[1]);
      await change();
      return config.callback({ find: () => ({ val: () => String(n) }) });
    }};
  }
  const purchase = () => buyFromMerchant(buyer, merchant, stockItem);
  const balances = () => [buyer, merchant].map(a => Number(a.system.money.gp.value));
  return { buyer, merchant, stockItem, purchase, prompt, balances, limit: () => limit };
}

test("purchases count whole bundles and leave the loose units in stock", async () => {
  const shop = fixture({ stock: 25 });
  shop.prompt(2);
  await shop.purchase();
  assert.equal(shop.limit(), 2);
  assert.equal(shop.stockItem.system.quantity.value, 5);
  assert.equal(shop.buyer.items.get("delivery").system.quantity.value, 20);
  assert.deepEqual(shop.balances(), [8, 2]);
});

const changesWhileShopping = {
  "spent funds": shop => { shop.buyer.system.money.gp.value = "0"; },
  "lost stock": shop => { shop.stockItem.system.quantity.value = 8; },
  "deleted item": shop => { shop.merchant.items.delete(shop.stockItem.id); },
  "new price": shop => { shop.stockItem.system.cost = "3 gp"; },
  "new bundle size": shop => { shop.stockItem.system.quantity.bundle = 5; }
};
for (const [name, change] of Object.entries(changesWhileShopping)) {
  test("confirmation detects " + name, async () => {
    const shop = fixture();
    shop.prompt(1, () => change(shop));
    await shop.purchase();
    assert.equal(shop.buyer.items.size, 0);
    assert.deepEqual(shop.balances(), [name === "spent funds" ? 0 : 10, 0]);
    assert.equal(shop.stockItem.system.quantity.value, name === "lost stock" ? 8 : 10);
  });
}

for (const step of ["debit", "credit", "stock", "new stack", "existing stack"]) {
  for (const failure of ["veto", "exception"]) {
    test(step + " " + failure + " leaves the purchase unapplied", async () => {
      const shop = fixture();
      if (step === "existing stack") {
        await shop.buyer.createEmbeddedDocuments("Item", [shop.stockItem.toObject()]);
      }
      const destination = shop.buyer.items.get("delivery");
      const fail = async () => {
        if (failure === "exception") throw Error("interrupted");
        return step === "new stack" ? [] : undefined;
      };
      if (step === "debit") shop.buyer.update = fail;
      if (step === "credit") shop.merchant.update = fail;
      if (step === "stock") shop.stockItem.update = fail;
      if (step === "new stack") shop.buyer.createEmbeddedDocuments = fail;
      if (step === "existing stack") destination.update = fail;
      shop.prompt(1);
      await shop.purchase();
      assert.deepEqual(shop.balances(), [10, 0]);
      assert.equal(shop.stockItem.system.quantity.value, 10);
      assert.equal(shop.buyer.items.size, destination ? 1 : 0);
      if (destination) assert.deepEqual(destination.system.quantity, { value: 10, max: 10, bundle: 10 });
    });
  }
}

test("unlimited stock can deliver multiple bundles from a zero-quantity listing", async () => {
  const shop = fixture({ stock: 0, ignoreQty: true });
  shop.prompt(3);
  await shop.purchase();
  assert.equal(shop.stockItem.system.quantity.value, 0);
  assert.equal(shop.buyer.items.get("delivery").system.quantity.value, 30);
  assert.deepEqual(shop.balances(), [7, 3]);
});

test("two simultaneous confirmations cannot sell the same final bundle twice", async () => {
  const shop = fixture();
  shop.prompt(1);
  await Promise.all([shop.purchase(), shop.purchase()]);
  assert.deepEqual(shop.balances(), [9, 1]);
  assert.equal(shop.stockItem.system.quantity.value, 0);
  assert.equal(shop.buyer.items.get("delivery").system.quantity.value, 10);
});

test("fractional prices transfer equal copper amounts and support formatted balances", async () => {
  const shop = fixture({ bundle: 1, price: "0.01 gp", buyerGp: 0 });
  shop.buyer.system.money.cp.value = "1";
  shop.merchant.system.money.gp.value = "1,000";
  shop.prompt(1);
  await shop.purchase();
  assert.equal(Number(shop.buyer.system.money.cp.value), 0);
  assert.equal(Number(shop.merchant.system.money.cp.value), 1);
  assert.equal(Number(shop.merchant.system.money.gp.value), 1000);
});

test("an altered delivery is removed before the original coins and stock are restored", async () => {
  const f = fixture();
  const create = f.buyer.createEmbeddedDocuments;
  f.buyer.createEmbeddedDocuments = async (type, [data]) => {
    data.system.quantity.value = 1;
    return create(type, [data]);
  };
  f.prompt(1);
  await f.purchase();
  assert.equal(f.buyer.items.size, 0);
  assert.equal(f.stockItem.system.quantity.value, 10);
  assert.deepEqual(f.balances(), [10, 0]);
});

test("a free item can be purchased with an empty purse", async () => {
  const f = fixture({ price: "0 gp", buyerGp: 0 });
  f.prompt(1);
  await f.purchase();
  assert.equal(f.buyer.items.get("delivery").system.quantity.value, 10);
  assert.deepEqual(f.balances(), [0, 0]);
});

test("unaffordable or incomplete bundles never open a purchase dialog", async () => {
  for (const options of [{ buyerGp: 0 }, { stock: 9 }]) {
    const f = fixture(options);
    f.prompt(1);
    await f.purchase();
    assert.equal(f.limit(), undefined);
    assert.equal(f.buyer.items.size, 0);
  }
});

test("a failed purchase restores the exact original coin denominations", async () => {
  const shop = fixture({ price: "2 gp", buyerGp: 0 });
  Object.assign(shop.buyer.system.money, { pp: { value: "1" }, cp: { value: "3" } });
  shop.merchant.system.money.gp.value = "1,000";
  const before = [shop.buyer, shop.merchant].map(actor => structuredClone(actor.system.money));
  shop.buyer.createEmbeddedDocuments = async () => [];
  shop.prompt(1);
  await shop.purchase();
  assert.deepEqual([shop.buyer.system.money, shop.merchant.system.money], before);
  assert.equal(shop.stockItem.system.quantity.value, 10);
});

test("closing the quantity dialog leaves both actors untouched", async () => {
  const shop = fixture();
  globalThis.Dialog = { prompt: async () => null };
  await shop.purchase();
  assert.deepEqual(shop.balances(), [10, 0]);
  assert.equal(shop.buyer.items.size, 0);
  assert.equal(shop.stockItem.system.quantity.value, 10);
});
