import { Hyp3eLogger } from "../helpers/logger.mjs"

export class Hyp3eDice {
  /**
   * Construct attack roll from relevant parts, return roll formula
   * @param {Object} rollData - roll dialog data object
   * @param {Object} itemData - Item/weapon/spell system data object
   * @param {Object} ammoData - Ammo system data object, if any
   * @param {Object} actorData - Owner/actor system data object, if any
   * @param {Object} targetData - Target/actor system data object, if any
   * @returns {Object} atkObj - Object containing the attack roll formula and debug formula
   */
  static buildAttackFormula(rollData, itemData, ammoData = null, actorData = null, targetData = null) {
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Roll data:`, rollData);
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Item data:`, itemData);
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Ammo data:`, ammoData);
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Actor data:`, actorData);
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Target data:`, targetData);

    // These will be updated later in the function
    // let atkRollParts = [];
    // let debugAtkRollParts = [];
    // let debugAtkRollFormula = "";

    /**************************************************************************
     * Gather & format attack modifiers for the attack roll
     *************************************************************************/

    // Does the Actor have a Str stat for attack modifiers?
    const formattedStrAtkMod = actorData?.str?.atkMod !== undefined 
      ? (parseInt(actorData.str.atkMod) > 0 
        ? `+${parseInt(actorData.str.atkMod)}` 
        : `${parseInt(actorData.str.atkMod)}`) 
      : "0";

    // Does the Actor have a Dex stat for attack modifiers?
    const formattedDexAtkMod = actorData?.dex?.atkMod !== undefined 
      ? (parseInt(actorData.dex.atkMod) > 0 
        ? `+${parseInt(actorData.dex.atkMod)}` 
        : `${parseInt(actorData.dex.atkMod)}`) 
      : "0";

    // FA & CA attack modifiers are always defined, even if they are null or zero
    const formattedFaAtkMod = parseInt(actorData.fa) > 0 ? `+${parseInt(actorData.fa)}` : `${parseInt(actorData.fa)}`;
    const formattedCaAtkMod = parseInt(actorData.ca) > 0 ? `+${parseInt(actorData.ca)}` : `${parseInt(actorData.ca)}`;

    // Conditional mods override the base item attack mod if applicable
    const conditionalMods = (itemData?.conditionalMods && Array.isArray(itemData?.conditionalMods)) ? this._getApplicableConditionalMods(itemData, actorData, targetData) : [];
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Applicable conditional mods:`, conditionalMods);
    const sumConditionalMods = conditionalMods.reduce((sum, mod) => sum + parseInt(mod.attack), 0);

    // Item attack modifier, either conditional or base item mod. If neither exists, default to 0.
    const itemAtkMod = sumConditionalMods !== 0 ? sumConditionalMods : (itemData?.atkMod ? parseInt(itemData?.atkMod) : 0);

    // Check if the weapon attack has Master or Grandmaster flags set
    const masteryMod = this.getWeaponMasteryMod(actorData, itemData);

    // Get the ammunition attack mod if one exists. 
    //  Ammunition attack mod must be included in its name, e.g. "Arrow +1" or "Bolt -2"
    const ammoMods = (ammoData?.realName && ammoData.realName !== "") 
      ? this._parseItemMod(ammoData.realName) 
      : {};

    // Ammo conditional modifiers, replaces existing ammo attack mod if applicable
    const ammoConditionalMods = (ammoData?.conditionalMods && Array.isArray(ammoData?.conditionalMods)) ? this._getApplicableConditionalMods(ammoData, actorData, targetData) : [];
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Ammunition conditional mods:`, ammoConditionalMods);
    const sumAmmoConditionalMods = ammoConditionalMods.reduce((sum, mod) => sum + parseInt(mod.attack), 0);

    // Set the ammo attack mod, either conditional or base ammo mod. 
    //  If neither exists, default to 0.
    const ammoAtkMod = sumAmmoConditionalMods !== 0 
      ? sumAmmoConditionalMods 
      : (ammoMods?.atkMod 
          ? parseInt(ammoMods.atkMod) 
          : 0);


    /**************************************************************************
     * Begin building the attack roll formula from the relevant parts, 
     * and construct the debug table.
     *************************************************************************/

    // All items start with their basic attack formula.
    //   For weapons, this includes the item attack mod, FA, and ST or DX mod.
    //     There may also be another item mod for magic ammunition.
    //   For spells with attack rolls, it might include FA, and ST or DX mods.
    //   For grenade-like items, it only includes the DX mod.
    let tmpAtkRollParts = rollData.roll.split("+");
    let atkRollParts = tmpAtkRollParts.map(str => {
      const s = str.trim();
      return s.startsWith("+") ? s.slice(1) : s;
    });

    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `Base attack roll parts:`, atkRollParts);

    // If the formula includes a fixed number like +1, integrate that into the base roll.
    //   This is a bit of a hack, but it works.
    if (atkRollParts.length > 1) {
      // Regex to match +1, -1, +2, -2, etc.
      const reNum = /[\+|\-]*\s*\d/;
      // Loop through the array and find a match if it exists
      atkRollParts.forEach((part, index) => {
        // Skip the first element, that should always be "1d20"
        if (index == 0) return;
        if (part.match(reNum)) {
          Hyp3eLogger.info("Hyp3eDice buildAttackFormula", "Found a fixed number in the formula: ", part);
          // If we find a match, remove it from the array
          atkRollParts.splice(index, 1);
          // Add it to the first element in the array
          let baseRoll = atkRollParts[0];
          atkRollParts[0] = `${baseRoll} + ${part}`;
        }
      })
    }

    // Start setting up the debug attack roll table & array
    let debugAtkRollFormula = "<b>Attack formula elements:</b><table class='chat-table'>";
    let debugAtkRollParts = [...atkRollParts];
    // Take the first element in the debug array and wrap it in the table html
    debugAtkRollParts[0] = `<tr><td>${debugAtkRollParts[0]}</td><td>${atkRollParts[0]}</td></tr>`;
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", "Debug attack roll parts:", debugAtkRollParts);

    // Strip '@item.atkMod' out since we add it automatically anyway...
    //   Ideally this won't ever happen, but some items might have it in their formula.
    if (atkRollParts.includes("@item.atkMod")) {
      Hyp3eLogger.info("Hyp3eDice buildAttackFormula", `${rollData.itemName} still has @itemData.atkMod in its formula!`);
      atkRollParts = atkRollParts.filter(part => (part != "@item.atkMod"));
      debugAtkRollParts = debugAtkRollParts.filter(part => (part != "@item.atkMod"));
    }

    // Apply the item attack mod if applicable
    if (itemAtkMod !== 0) {
      const itemAtkModStr = itemAtkMod > 0 ? `+${itemAtkMod}` : `${itemAtkMod}`;
      if (atkRollParts.length > 1) {
        atkRollParts.splice(1, 0, itemAtkMod);
        debugAtkRollParts.splice(1, 0, `<tr><td>Item Atk Mod</td><td>${itemAtkModStr}</td></tr>`);
      } else {
        atkRollParts.push(itemAtkMod);
        debugAtkRollParts.push(`<tr><td>Item Atk Mod</td><td>${itemAtkModStr}</td></tr>`);
      }
    }
    // Apply the ammunition attack mod if applicable
    if (ammoAtkMod !== 0) {
      const ammoAtkModStr = ammoAtkMod > 0 ? `+${ammoAtkMod}` : `${ammoAtkMod}`;
      if (atkRollParts.length > 1) {
        atkRollParts.splice(2, 0, ammoAtkMod);
        debugAtkRollParts.splice(2, 0, `<tr><td>Ammo Atk Mod</td><td>${ammoAtkModStr}</td></tr>`);
      } else {
        atkRollParts.push(ammoAtkMod);
        debugAtkRollParts.push(`<tr><td>Ammo Atk Mod</td><td>${ammoAtkModStr}</td></tr>`);
      }
    }

    // For weapons, the formulas are pretty standard.
    if (itemData.itemType == "weapon") {
      // Remove Fighting Ability, we will re-add it later if this isn't a grenade
      atkRollParts = atkRollParts.filter(part => (part != "@fa"));
      debugAtkRollParts = debugAtkRollParts.filter(part => (part != "@fa"));

      // Grenade-like items only use the character's DX attack mod
      if (itemData.isGrenade) {
        // If @dex.atkMod exists, remove it first
        atkRollParts = atkRollParts.filter(part => (part != "@dex.atkMod"));
        debugAtkRollParts = debugAtkRollParts.filter(part => (part != "@dex.atkMod"));
        // By removing and re-adding, we ensure the parts are in the order we want
        if (actorData?.dex?.atkMod !== undefined) {
          atkRollParts.push(actorData.dex.atkMod);
          debugAtkRollParts.push(`<tr><td>DX Atk Mod</td><td>${formattedDexAtkMod}</td></tr>`);
        }
      } else {
        // Most weapons fall into this section...

        // Add Fighting Ability, even if it's zero
        atkRollParts.push(actorData.fa);
        debugAtkRollParts.push(`<tr><td>Fighting Ability</td><td>${formattedFaAtkMod}</td></tr>`)

        // Characters add ST or DX mods based on what the formula already has in it.
        //   We do this because some people may have custom formulas that don't 
        //   use ST or DX mods, or use them in non-standard ways.
        //   For example, they might have a Rapier that uses dex.atkMod instead 
        //   of str.atkMod.
        if (atkRollParts.includes("@str.atkMod")) {
          // Remove @str.atkMod first
          atkRollParts = atkRollParts.filter(part => (part != "@str.atkMod"))
          debugAtkRollParts = debugAtkRollParts.filter(part => (part != "@str.atkMod"))
          // By removing and re-adding, we ensure the parts are in the order we want
          if (actorData?.str?.atkMod !== undefined) {
            atkRollParts.push(actorData.str.atkMod)
            debugAtkRollParts.push(`<tr><td>ST Atk Mod</td><td>${formattedStrAtkMod}</td></tr>`)
          }
        }
        if (atkRollParts.includes("@dex.atkMod")) {
          // Remove @dex.atkMod first
          atkRollParts = atkRollParts.filter(part => (part != "@dex.atkMod"))
          debugAtkRollParts = debugAtkRollParts.filter(part => (part != "@dex.atkMod"))
          // By removing and re-adding, we ensure the parts are in the order we want
          if (actorData?.dex?.atkMod !== undefined) {
            atkRollParts.push(actorData.dex.atkMod)
            debugAtkRollParts.push(`<tr><td>DX Atk Mod</td><td>${formattedDexAtkMod}</td></tr>`)
          }
        }
      }

    } else if (itemData.itemType == "spell") {
      // Spell attack formulas are so bespoke, we need to handle each variable separately
      if (atkRollParts.includes("@ca")) {
        atkRollParts[atkRollParts.indexOf("@ca")] = actorData.ca
        debugAtkRollParts[debugAtkRollParts.indexOf("@ca")] = `<tr><td>Casting Ability</td><td>${formattedCaAtkMod}</td></tr>`
      }
      if (atkRollParts.includes("@fa")) {
        atkRollParts[atkRollParts.indexOf("@fa")] = actorData.fa
        debugAtkRollParts[debugAtkRollParts.indexOf("@fa")] = `<tr><td>Fighting Ability</td><td>${formattedFaAtkMod}</td></tr>`
      }
      if (atkRollParts.includes("@str.atkMod")) {
        atkRollParts[atkRollParts.indexOf("@str.atkMod")] = actorData.str?.atkMod ? actorData.str?.atkMod : 0;
        debugAtkRollParts[debugAtkRollParts.indexOf("@str.atkMod")] = actorData.str?.atkMod ? `<tr><td>ST Atk Mod</td><td>${formattedStrAtkMod}</td></tr>` : `<tr><td>ST Atk Mod</td><td>0</td></tr>`;
      }
      if (atkRollParts.includes("@dex.atkMod")) {
        atkRollParts[atkRollParts.indexOf("@dex.atkMod")] = actorData.dex?.atkMod ? actorData.dex?.atkMod : 0
        debugAtkRollParts[debugAtkRollParts.indexOf("@dex.atkMod")] = actorData.dex?.atkMod ? `<tr><td>DX Atk Mod</td><td>${formattedDexAtkMod}</td></tr>` : `<tr><td>DX Atk Mod</td><td>0</td></tr>`;
      }
    }

    // Add Weapon Mastery mod if applicable
    if (masteryMod > 0) {
      // Is the actor using a bow or crossbow, and is the target at point-blank range?
      let pointBlank = ""
      if (rollData.itemName.toLowerCase().includes("crossbow")) {
        if (rollData.gridDistance >= 6 && rollData.gridDistance <= 50) {
          masteryMod += 1
          pointBlank = " + point blank"
        }
      } else if (rollData.itemName.toLowerCase().includes("bow")) {
        if (rollData.gridDistance >= 6 && rollData.gridDistance <= 30) {
          masteryMod += 1
          pointBlank = " + point blank"
        }
      }
      // Apply the weapon mastery/grandmastery mod
      atkRollParts.push(masteryMod)
      debugAtkRollParts.push(`<tr><td>Mastery Mod${pointBlank}</td><td>+${masteryMod}</td></tr>`)
    }

    // Add combat option modifiers, if any
    if (actorData?.combatOptions && actorData.combatOptions.length > 0) {
      // Expand the actor's combat options array into a collection of objects
      const combatOptionsArr = actorData.combatOptions;  
      const combatOptions = {};
      combatOptionsArr.forEach(id => {
        combatOptions[id] = CONFIG.HYP3E.combatOptions[id];
      });
  
      // Select all combat options that have an 'attack' property, and apply those
      const attackOptions = Object.fromEntries(
        Object.entries(combatOptions)
          .filter(([, value]) => 'attack' in value)
      );
      for (const [key, opt] of Object.entries(attackOptions)) {
        atkRollParts.push(opt.attack);
        const optionMod = parseInt(opt.attack) > 0 ? `+${parseInt(opt.attack)}` : `${parseInt(opt.attack)}`;
        debugAtkRollParts.push(`<tr><td>${opt.name}</td><td>${optionMod}</td></tr>`)
      }
    }

    // Add situational modifier from the roll dialog
    if (rollData?.sitMod && parseInt(rollData.sitMod) !== 0) {
      atkRollParts.push(rollData.sitMod)
      const rollSitMod = parseInt(rollData.sitMod) > 0 ? `+${parseInt(rollData.sitMod)}` : `${parseInt(rollData.sitMod)}`;
      debugAtkRollParts.push(`<tr><td>Sit Mod</td><td>${rollSitMod}</td></tr>`)
    }

    // Add range modifier from the roll dialog, if needed
    if (rollData?.rangeMod) {
      atkRollParts.push(rollData.rangeMod)
      debugAtkRollParts.push(`<tr><td>Range Mod</td><td>${rollData.rangeMod}</td></tr>`)
    }

    // Log the attack roll parts & the constructed formula
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", "Attack roll parts:", atkRollParts);
    Hyp3eLogger.info("Hyp3eDice buildAttackFormula", "Debug attack roll parts:", debugAtkRollParts);
    debugAtkRollFormula += debugAtkRollParts.join("") + "</table>"

    // Construct the attack roll formula from parts, and return an object with the formula and debug formula
    const atkRollFormula = atkRollParts.join(" + ")
    const atkObj = {
        formula: atkRollFormula,
        debugFormula: debugAtkRollFormula
    }
    return atkObj
  }

  /**
   * Construct damage roll from relevant parts, return roll formula
   * @param {Object} itemData - Item/weapon/spell system data object
   * @param {Object} ammoData - Ammo system data object, if any
   * @param {Object} actorData - Owner/actor system data object, if any
   * @param {Object} targetData - Target/actor system data object, if any
   * @returns {Object} dmgObj - Object containing the damage roll formula and debug formula
   */
  static buildDamageFormula(itemData, ammoData = null, actorData = null, targetData = null) {
    let dmgRollParts = [];
    let debugDmgRollParts = [];
    let dmgIcons = [];
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Item damage type: ${itemData?.dmgType}, item data:`, itemData);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Ammo damage type: ${ammoData?.dmgType}, ammo data:`, ammoData);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Actor data:`, actorData);

    // Format these output strings for later
    // let formattedStrDmgMod = "0";

    /**************************************************************************
     * Gather & format damage modifiers for the damage roll
     *************************************************************************/

    // Does the Actor have a Str stat for damage modifiers?
    const formattedStrDmgMod = actorData?.str?.dmgMod !== undefined 
      ? (parseInt(actorData.str.dmgMod) > 0 
        ? `+${parseInt(actorData.str.dmgMod)}` 
        : `${parseInt(actorData.str.dmgMod)}`) 
      : "0";

    // FA and CA are always defined, even if they are null or zero. These are not 
    //  normally used in damage formulas, but we want to support them in case a 
    //  user wants to create a custom item that does so.
    const faDmgMod = parseInt(actorData.fa) > 0 ? `+${parseInt(actorData.fa)}` : `${parseInt(actorData.fa)}`;
    const caDmgMod = parseInt(actorData.ca) > 0 ? `+${parseInt(actorData.ca)}` : `${parseInt(actorData.ca)}`;

    // Weapon conditional modifiers, if any
    const conditionalMods = (itemData?.conditionalMods && Array.isArray(itemData?.conditionalMods)) ? this._getApplicableConditionalMods(itemData, actorData, targetData) : [];
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Applicable conditional mods:`, conditionalMods);
    // Sum applicable conditional mods to a single number
    const sumConditionalMods = conditionalMods.reduce((sum, mod) => sum + parseInt(mod.damage), 0);

    // Conditional mods override base weapon modifier if applicable.
    //  If neither exists, default to 0.
    const itemDmgMod = sumConditionalMods !== 0 
      ? sumConditionalMods 
      : (itemData?.dmgMod 
        ? parseInt(itemData.dmgMod) 
        : 0);

    // Ammo conditional modifiers, replaces existing ammo damage mod and/or dice if applicable
    const ammoConditionalMods = (ammoData?.conditionalMods && Array.isArray(ammoData?.conditionalMods)) 
      ? this._getApplicableConditionalMods(ammoData, actorData, targetData) 
      : [];
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Ammunition conditional mods:`, ammoConditionalMods);

    // Base damage type is either the ammo damage type (if it exists and is not 
    //  "basic") or the item damage type. If neither exists, fail over to "basic".
    const baseDmgType = (ammoData?.dmgType && ammoData.dmgType.toLowerCase() !== "basic") 
      ? ammoData.dmgType 
      : itemData.dmgType || "basic";
    const baseDmgLabel = CONFIG.HYP3E.damageTypes[baseDmgType] || "Basic";
    const baseIcon = CONFIG.HYP3E.damageTypeIcons[baseDmgType] || CONFIG.HYP3E.damageTypeIcons["basic"];
    dmgIcons.push(`<span>${baseIcon}</span>`);

    // Check for additional damage types, to be used later
    const addlDmgTypes = (itemData?.addlDmg && Array.isArray(itemData?.addlDmg)) ? itemData?.addlDmg : [];
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Additional damage types:`, addlDmgTypes);

    // Check for legacy alternate damage types, log but ignore. 
    //  These should have been migrated but there must have been an error.
    let altDmgTypes = {};
    if (!addlDmgTypes) {
      if (itemData.altDmg) {
        altDmgTypes = Object.keys(itemData?.altDmg).length ? itemData.altDmg : {};
        Hyp3eLogger.warn("Hyp3eDice buildDamageFormula", `Alternate damage types on ${itemData.realName} failed to migrate:`, altDmgTypes);  
      }
    }

    // I may regret this, but I'm going to assume we will never have more than 2 damage fields 
    //  (1-hand and 2-hand) and hard-code it into this function.
    let dmgRoll2Parts = [];
    let debugDmgRoll2Parts = [];
    let damageGroups = [];  // Damage array for 1H groups
    let damageGroups2h = [];  // Damage array for 2H groups

    // 1-hand and 2-hand damage formulas may be overwritten later by conditional 
    //  damage formulas, so we need to store them in variables.
    //  Also, ammo damage formulas override the weapon's damage formula.
    let damageFormula1h = (ammoData?.damage && ammoData.damage !== "") 
      ? ammoData.damage 
      : itemData.damage;
    let damageFormula2h = itemData?.damage2h || "";

    // If conditional damage formulas exist, replace the base formulas with those.
    //  Note that it is possible to have multiple conditional damage configurations, 
    //  but we will only use the last match in the array. It is incumbent on the 
    //  GM to ensure that conditional damage configurations are mutually exclusive.
    conditionalMods.forEach((mod) => {
      if (mod.dmgFormula && mod.dmgFormula !== "") {
        damageFormula1h = mod.dmgFormula;
      }
      if (mod.dmgFormula2h && mod.dmgFormula2h !== "") {
        damageFormula2h = mod.dmgFormula2h;
      }
    });

    // Ammo conditional damage formula overrides the weapon's damage dice if applicable. 
    //  Note that it is possible to have multiple conditional damage configurations, but 
    //  we will only use the last match in the array. It is incumbent on the GM to 
    //  ensure that conditional damage configurations are mutually exclusive.
    ammoConditionalMods.forEach((mod) => {
      if (mod.dmgFormula && mod.dmgFormula !== "") {
        damageFormula1h = mod.dmgFormula;
      }
    });


    /**************************************************************************
     * Begin building the damage roll formula from the relevant parts, 
     * and construct the debug table.
     *************************************************************************/

    // All items start with the base damage formula
    dmgRollParts.push(damageFormula1h);

    // Add the debug message header and first table row
    debugDmgRollParts.push(`<b>Damage formula elements:</b><table class="chat-table">`);
    debugDmgRollParts.push(`<tr><td>${baseDmgLabel} Dmg</td><td>${damageFormula1h}</td></tr>`);

    // Do we have 2-handed damage?
    if (damageFormula2h !== "") {
      dmgRoll2Parts.push(damageFormula2h);
      debugDmgRoll2Parts.push(`<b>Damage formula elements:</b><table class="chat-table">`);
      debugDmgRoll2Parts.push(`<tr><td>${baseDmgLabel} Dmg</td><td>${damageFormula2h}</td></tr>`);
    }

    // Reformat the item damage string for commonly-used variables
    // ST Dmg Mod
    const strDmgModRegex = /\+\s*@str.dmgMod/g
    if (debugDmgRollParts[1].match(strDmgModRegex) > "") {
      // if (actorData?.actorType == "character") {
      if (actorData?.str?.dmgMod !== undefined) {
        dmgRollParts[0] = dmgRollParts[0].replace(strDmgModRegex, `+ ${actorData.str.dmgMod}`);
        debugDmgRollParts[1] = debugDmgRollParts[1].replace(strDmgModRegex, "");
        debugDmgRollParts.push(`<tr><td>ST Dmg Mod</td><td>${formattedStrDmgMod}</td></tr>`);
      } else {
        // NPCs/monsters don't have a ST attribute, so remove that variable
        dmgRollParts[0] = dmgRollParts[0].replace(strDmgModRegex, "");
        debugDmgRollParts[1] = debugDmgRollParts[1].replace(strDmgModRegex, "");
        debugDmgRollParts.push(`<tr><td>ST Dmg Mod</td><td>0</td></tr>`);
      }
    }
    if (damageFormula2h !== "") {
      if (debugDmgRoll2Parts[1].match(strDmgModRegex) > "") {
        if (actorData?.str?.dmgMod !== undefined) {
          dmgRoll2Parts[0] = dmgRoll2Parts[0].replace(strDmgModRegex, `+ ${actorData.str.dmgMod}`);
          debugDmgRoll2Parts[1] = debugDmgRoll2Parts[1].replace(strDmgModRegex, "");
          debugDmgRoll2Parts.push(`<tr><td>ST Dmg Mod</td><td>${formattedStrDmgMod}</td></tr>`);
        } else {
          // NPCs/monsters don't have a ST attribute, so remove that variable
          dmgRoll2Parts[0] = dmgRoll2Parts[0].replace(strDmgModRegex, "");
          debugDmgRoll2Parts[1] = debugDmgRoll2Parts[1].replace(strDmgModRegex, "");
          debugDmgRoll2Parts.push(`<tr><td>ST Dmg Mod</td><td>0</td></tr>`);
        }
      }
    }

    // NOTE: Fighting Ability is not normally used in damage formulas, but we want to
    //  support it here in case a user wants to create a custom item that does so.
    // Fighting Ability
    const faRegex = /\+\s*@fa/g
    if (debugDmgRollParts[1].match(faRegex) > "") {
      // Fix if FA is null
      if (actorData.fa == null) actorData.fa = 0;
      dmgRollParts[0] = dmgRollParts[0].replace(faRegex, `+ ${actorData.fa}`);
      debugDmgRollParts[1] = debugDmgRollParts[1].replace(faRegex, "");
      debugDmgRollParts.push(`<tr><td>Fighting Ability</td><td>${faDmgMod}</td></tr>`);
    }
    if (damageFormula2h !== "") {
      if (debugDmgRoll2Parts[1].match(faRegex) > "") {
        dmgRoll2Parts[0] = dmgRoll2Parts[0].replace(faRegex, `+ ${actorData.fa}`);
        debugDmgRoll2Parts[1] = debugDmgRoll2Parts[1].replace(faRegex, "");
        debugDmgRoll2Parts.push(`<tr><td>Fighting Ability</td><td>${faDmgMod}</td></tr>`);
      }
    }

    // Casting Ability
    const caRegex = /\+\s*@ca/g
    if (debugDmgRollParts[1].match(caRegex) > "") {
      // Temp fix if CA is null
      if (actorData.ca == null) actorData.ca = 0;

      // This is where we override the actor's CA if the spell is being cast from an item
      dmgRollParts[0] = dmgRollParts[0].replace(caRegex, `+ ${actorData.ca}`);
      debugDmgRollParts[1] = debugDmgRollParts[1].replace(caRegex, "");
      debugDmgRollParts.push(`<tr><td>Casting Ability</td><td>${caDmgMod}</td></tr>`);
    }
    if (damageFormula2h !== "") {
      if (debugDmgRoll2Parts[1].match(caRegex) > "") {
        dmgRoll2Parts[0] = dmgRoll2Parts[0].replace(caRegex, `+ ${actorData.ca}`);
        debugDmgRoll2Parts[1] = debugDmgRoll2Parts[1].replace(caRegex, "");
        debugDmgRoll2Parts.push(`<tr><td>Casting Ability</td><td>${caDmgMod}</td></tr>`);
      }
    }

    // Apply the item damage mod if needed
    if (itemDmgMod !== 0) {
      const itemDmgModStr = itemDmgMod > 0 ? `+${itemDmgMod}` : `${itemDmgMod}`;
      dmgRollParts.push(itemDmgMod);
      debugDmgRollParts.push(`<tr><td>Item Dmg Mod</td><td>${itemDmgModStr}</td></tr>`);
      if (damageFormula2h !== "") {
        dmgRoll2Parts.push(itemDmgMod);
        debugDmgRoll2Parts.push(`<tr><td>Item Dmg Mod</td><td>${itemDmgModStr}</td></tr>`);
      }
    }

    // Ammunition damage mod must be included in its name, e.g. "Arrow +1" or "Bolt -2"
    const ammoMods = (ammoData?.realName && ammoData.realName !== "") ? this._parseItemMod(ammoData.realName) : {};
    let ammoDmgMod = ammoMods?.dmgMod ? parseInt(ammoMods.dmgMod) : 0;

    // // Ammo conditional modifiers, replaces existing ammo damage mod if applicable
    // const ammoConditionalMods = (ammoData?.conditionalMods && Array.isArray(ammoData?.conditionalMods)) ? this._getApplicableConditionalMods(ammoData, actorData, targetData) : [];
    // Hyp3eLogger.info("Hyp3eDice buildDamageFormula", `Ammunition conditional mods:`, ammoConditionalMods);
    const sumAmmoConditionalMods = ammoConditionalMods.reduce((sum, mod) => sum + parseInt(mod.damage), 0);
    if (sumAmmoConditionalMods !== 0) {
      ammoDmgMod = sumAmmoConditionalMods;
    }

    // Apply the ammunition damage mod if needed
    if (ammoDmgMod !== 0) {
      const ammoDmgModStr = ammoDmgMod > 0 ? `+${ammoDmgMod}` : `${ammoDmgMod}`;
      dmgRollParts.push(ammoDmgMod);
      debugDmgRollParts.push(`<tr><td>Ammo Dmg Mod</td><td>${ammoDmgModStr}</td></tr>`);
      // I can't imagine any missile weapons that would have 2-handed damage, but just in case...
      if (damageFormula2h !== "") {
        dmgRoll2Parts.push(ammoDmgMod);
        debugDmgRoll2Parts.push(`<tr><td>Ammo Dmg Mod</td><td>${ammoDmgModStr}</td></tr>`);
      }
    }

    // Apply the character's (not npc's) ST damage mod if the item is a melee weapon
    if (itemData.melee) {
      // if (actorData?.actorType == "character") {
      if (actorData?.str?.dmgMod !== undefined) {
        dmgRollParts.push(formattedStrDmgMod.replace("+", ""));
        debugDmgRollParts.push(`<tr><td>ST Dmg Mod</td><td>${formattedStrDmgMod}</td></tr>`);
        if (damageFormula2h !== "") {
          dmgRoll2Parts.push(formattedStrDmgMod.replace("+", ""));
          debugDmgRoll2Parts.push(`<tr><td>ST Dmg Mod</td><td>${formattedStrDmgMod}</td></tr>`);
        }
      }
    }
    // Apply the character's ST damage mod if the item has the "strDmgAdj" annotation (missile weapons)
    if (itemData.missile && Array.isArray(itemData.annotations) && 
                      (itemData.annotations?.includes("hurled") || 
                        itemData.annotations?.includes("strDmgAdj"))) {
      const baseFormula = damageFormula1h || "";
      const hasStrVar = baseFormula.includes("@str.dmgMod");

      if (!hasStrVar) {
        if (actorData?.str?.dmgMod !== undefined) {
          dmgRollParts.push(formattedStrDmgMod.replace("+", ""));
          debugDmgRollParts.push(`<tr><td>ST Dmg Mod (annotation)</td><td>${formattedStrDmgMod}</td></tr>`);
          if (damageFormula2h !== "") {
            dmgRoll2Parts.push(formattedStrDmgMod.replace("+", ""));
            debugDmgRoll2Parts.push(`<tr><td>ST Dmg Mod (annotation)</td><td>${formattedStrDmgMod}</td></tr>`);
          }
        }
      }
    }

    // Check if the weapon attack has Master or Grandmaster flags set
    const masteryMod = this.getWeaponMasteryMod(actorData, itemData);

    // Add Weapon Mastery mod, if applicable
    if (masteryMod > 0) {
      dmgRollParts.push(masteryMod)
      debugDmgRollParts.push(`<tr><td>Mastery Mod</td><td>+${masteryMod}</td></tr>`)
      if (damageFormula2h !== "") {
        dmgRoll2Parts.push(masteryMod)
        debugDmgRoll2Parts.push(`<tr><td>Mastery Mod</td><td>+${masteryMod}</td></tr>`)
      }
    }

    // Does the actor have a temporary damage mod applied?
    if (actorData?.tempDmgMod && parseInt(actorData.tempDmgMod) != 0) {
      const tempDmgMod = parseInt(actorData.tempDmgMod) > 0 ? `+${parseInt(actorData.tempDmgMod)}` : `${parseInt(actorData.tempDmgMod)}`;
      dmgRollParts.push(tempDmgMod.replace("+", ""))
      debugDmgRollParts.push(`<tr><td>Effect Mod</td><td>${tempDmgMod}</td></tr>`)
      if (damageFormula2h !== "") {
        dmgRoll2Parts.push(tempDmgMod.replace("+", ""))
        debugDmgRoll2Parts.push(`<tr><td>Effect Mod</td><td>${tempDmgMod}</td></tr>`)
      }
    }

    // Add damage-related combat options, if any
    if (actorData?.combatOptions && actorData.combatOptions.length > 0) {
      // Expand the actor's combat options array into a collection of objects
      const combatOptionsArr = actorData.combatOptions;  
      const combatOptions = {};
      combatOptionsArr.forEach(id => {
        combatOptions[id] = CONFIG.HYP3E.combatOptions[id];
      });
  
      // Select all combat options that have a 'damage' property, and apply those
      const damageOptions = Object.fromEntries(
        Object.entries(combatOptions)
          .filter(([, value]) => 'damage' in value)
      );
      for (const [key, opt] of Object.entries(damageOptions)) {
        dmgRollParts.push(opt.damage);
        const optionMod = parseInt(opt.damage) > 0 ? `+${parseInt(opt.damage)}` : `${parseInt(opt.damage)}`;
        debugDmgRollParts.push(`<tr><td>${opt.name}</td><td>${optionMod}</td></tr>`)
        if (damageFormula2h !== "") {
          dmgRoll2Parts.push(opt.damage)
          debugDmgRoll2Parts.push(`<tr><td>${opt.name}</td><td>${optionMod}</td></tr>`)
        }
      }
    }

    // Before additional damage, record how many parts are for base (for both 1H and 2H)
    const numBaseParts = dmgRollParts.length;
    const numBaseParts2h = dmgRoll2Parts.length;

    // Do we have any alternate damage types?
    // if (Object.keys(altDmgTypes).length > 0) {
    //   for (let [k, v] of Object.entries(altDmgTypes)) {
    //     dmgRollParts.push(v)
    //     const dmgType = CONFIG.HYP3E.damageTypes[k];
    //     const altIcon = CONFIG.HYP3E.damageTypeIcons[k.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
    //     debugDmgRollParts.push(`<tr><td>${dmgType} Dmg</td><td>+${v}</td></tr>`)
    //     dmgIcons.push(`<span>${altIcon}</span>`);

    //     if (damageFormula2h !== "") {
    //       dmgRoll2Parts.push(v)
    //       debugDmgRoll2Parts.push(`<tr><td>${dmgType} Dmg</td><td>+${v}</td></tr>`)
    //     }
    //   }
    // }
    // Do we have any additional damage types?
    if (addlDmgTypes.length > 0) {
      addlDmgTypes.forEach(addl => {
        dmgRollParts.push(addl.formula)
        const dmgType = CONFIG.HYP3E.damageTypes[addl.type] || addl.type;
        const addlIcon = CONFIG.HYP3E.damageTypeIcons[addl.type.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
        debugDmgRollParts.push(`<tr><td>${dmgType} Dmg</td><td>+${addl.formula}</td></tr>`)
        dmgIcons.push(`<span>${addlIcon}</span>`);

        if (damageFormula2h !== "") {
          dmgRoll2Parts.push(addl.formula)
          debugDmgRoll2Parts.push(`<tr><td>${dmgType} Dmg</td><td>+${addl.formula}</td></tr>`)
        }
      });
    }
    // Does the ammo have any additional damage types?
    if (ammoData?.addlDmg && Array.isArray(ammoData?.addlDmg) && ammoData.addlDmg.length > 0) {
      ammoData.addlDmg.forEach(addl => {
        dmgRollParts.push(addl.formula)
        const dmgType = CONFIG.HYP3E.damageTypes[addl.type] || addl.type;
        const addlIcon = CONFIG.HYP3E.damageTypeIcons[addl.type.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
        debugDmgRollParts.push(`<tr><td>${dmgType} Dmg</td><td>+${addl.formula}</td></tr>`)
        dmgIcons.push(`<span>${addlIcon}</span>`);
      });
    }

    // Finish the debug damage roll table
    debugDmgRollParts.push(`</table>`)
    if (damageFormula2h !== "") { debugDmgRoll2Parts.push(`</table>`) }

    // New: Compute term counts per part (handles if any part like damageFormula1h has multiple terms, e.g., '1d6 + 1d4')
    const termCounts = dmgRollParts.map(part => {
      if (!part) return 0;
      const tempRoll = new Roll(`${part}`);  // No actorData needed, since vars are replaced
      return tempRoll.terms.filter(t => !(t instanceof foundry.dice.terms.OperatorTerm)).length;
    });

    const termCounts2h = dmgRoll2Parts.map(part => {
      if (!part) return 0;
      const tempRoll = new Roll(`${part}`);
      return tempRoll.terms.filter(t => !(t instanceof foundry.dice.terms.OperatorTerm)).length;
    });

    // New: Build damageGroups for 1H
    let currentTermStart = 0;
    // Base group
    const baseTermCount = termCounts.slice(0, numBaseParts).reduce((a, b) => a + b, 0);
    damageGroups.push({
      dmgType: baseDmgType,
      termStart: currentTermStart,
      termCount: baseTermCount,
      icon: baseIcon,
      label: `${baseDmgLabel} Damage`  // e.g. "Slashing Damage", "Fire Damage"
    });
    currentTermStart += baseTermCount;

    // Alt damage groups (LEGACY)
    // if (Object.keys(altDmgTypes).length > 0) {
    //   Object.keys(altDmgTypes).forEach((k, idx) => {
    //     const altIdx = numBaseParts + idx;
    //     const altTermCount = termCounts[altIdx];
    //     const altIcon = CONFIG.HYP3E.damageTypeIcons[k.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
    //     damageGroups.push({
    //       dmgType: k,
    //       termStart: currentTermStart,
    //       termCount: altTermCount,
    //       icon: altIcon,
    //       label: CONFIG.HYP3E.damageTypes[k] || k.charAt(0).toUpperCase() + k.slice(1)  // fallback to capitalized key
    //     });
    //     currentTermStart += altTermCount;
    //   });
    // }

    // Addl damage groups replaces the above
    if (addlDmgTypes.length > 0) {
      addlDmgTypes.forEach((addl, idx) => {
        const addlIdx = numBaseParts + idx;
        const addlTermCount = termCounts[addlIdx];
        const addlIcon = CONFIG.HYP3E.damageTypeIcons[addl.type.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
        damageGroups.push({
          dmgType: addl.type,
          termStart: currentTermStart,
          termCount: addlTermCount,
          icon: addlIcon,
          label: CONFIG.HYP3E.damageTypes[addl.type] || addl.type.charAt(0).toUpperCase() + addl.type.slice(1)  // fallback to capitalized key
        });
        currentTermStart += addlTermCount;
      });
    }
    // Additional damage groups for ammo
    if (ammoData?.addlDmg && Array.isArray(ammoData?.addlDmg) && ammoData.addlDmg.length > 0) {
      ammoData.addlDmg.forEach((addl, idx) => {
        const addlIdx = numBaseParts + idx;
        const addlTermCount = termCounts[addlIdx];
        const addlIcon = CONFIG.HYP3E.damageTypeIcons[addl.type.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
        damageGroups.push({
          dmgType: addl.type,
          termStart: currentTermStart,
          termCount: addlTermCount,
          icon: addlIcon,
          label: CONFIG.HYP3E.damageTypes[addl.type] || addl.type.charAt(0).toUpperCase() + addl.type.slice(1)  // fallback to capitalized key
        });
        currentTermStart += addlTermCount;
      });
    }

    // Repeat for 2H groups
    currentTermStart = 0;
    const baseTermCount2h = termCounts2h.slice(0, numBaseParts2h).reduce((a, b) => a + b, 0);
    if (damageFormula2h !== "") {
      damageGroups2h.push({
        dmgType: baseDmgType,
        termStart: currentTermStart,
        termCount: baseTermCount2h,
        icon: baseIcon,
        label: `${baseDmgLabel} Damage`  // e.g. "Slashing Damage", "Fire Damage"
      });
      currentTermStart += baseTermCount2h;

      // Alt damage groups for 2H (LEGACY)
      // if (Object.keys(altDmgTypes).length > 0) {
      //   Object.keys(altDmgTypes).forEach((k, idx) => {
      //     const altIdx = numBaseParts2h + idx;
      //     const altTermCount = termCounts2h[altIdx];
      //     const altIcon = CONFIG.HYP3E.damageTypeIcons[k.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
      //     damageGroups2h.push({
      //       dmgType: k,
      //       termStart: currentTermStart,
      //       termCount: altTermCount,
      //       icon: altIcon,
      //       label: CONFIG.HYP3E.damageTypes[k] || k.charAt(0).toUpperCase() + k.slice(1)  // fallback to capitalized key
      //     });
      //     currentTermStart += altTermCount;
      //   });
      // }

      // Addl damage groups for 2H replaces the above
      if (addlDmgTypes.length > 0) {
        addlDmgTypes.forEach((addl, idx) => {
          const addlIdx = numBaseParts2h + idx;
          const addlTermCount = termCounts2h[addlIdx];
          const addlIcon = CONFIG.HYP3E.damageTypeIcons[addl.type.toLowerCase()] ?? CONFIG.HYP3E.damageTypeIcons["basic"];
          damageGroups2h.push({
            dmgType: addl.type,
            termStart: currentTermStart,
            termCount: addlTermCount,
            icon: addlIcon,
            label: CONFIG.HYP3E.damageTypes[addl.type] || addl.type.charAt(0).toUpperCase() + addl.type.slice(1)  // fallback to capitalized key
          });
          currentTermStart += addlTermCount;
        });
      }
    }

    // Log the damage roll parts & the constructed formula
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Damage roll parts:", dmgRollParts);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Debug damage parts:", debugDmgRollParts);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Damage groups:", damageGroups);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Damage 2H roll parts:", dmgRoll2Parts);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Debug damage 2H parts:", debugDmgRoll2Parts);
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Damage groups 2H:", damageGroups2h);

    // Construct the damage roll formula from parts, and return an object with the formula and debug formula
    const dmgObj = {
      baseRoll: damageFormula1h,
      formula: dmgRollParts.join(" + "),
      debugFormula: debugDmgRollParts.join(""),
      baseRoll2h: damageFormula2h,
      formula2h: dmgRoll2Parts.join(" + "),
      debugFormula2h: debugDmgRoll2Parts.join(""),
      dmgIcons: dmgIcons.join(""),
      damageGroups,
      damageGroups2h
    }
    Hyp3eLogger.info("Hyp3eDice buildDamageFormula", "Final damage formula object:", dmgObj);
    return dmgObj;
  }

  /**
   * Roll a formula, resolve it using provided roll data, and check if it succeeds.
   * @param {string} formula - The roll formula string (e.g., "1d20 + @str.atkMod").
   * @param {object} rollData - Actor or item roll data context.
   * @param {number} target - The target number to compare against.
   * @param {string} [comparison="le"] - Comparison type: "le" (≤) or "ge" (≥).
   * @returns {Promise<object>} An object containing: roll, total, success (boolean).
   */
  static async rollFormulaAndEvaluateSuccess(formula, rollData, target, comparison = "ge") {
    if (!formula || typeof parseInt(target) !== "number") {
      const msg = `Missing formula or target number.`;
      Hyp3eLogger.error("Hyp3eDice rollFormulaAndEvaluateSuccess", `${msg} Incoming formula & target:`, {formula, target});
      ui.notifications.error(msg);
      return { roll: null, total: null, success: false };
    }

    let roll = new Roll(formula, rollData);
    try {
      await roll.roll();
    } catch (error) {
      const msg = `Error evaluating roll formula.`;
      Hyp3eLogger.error("Hyp3eDice rollFormulaAndEvaluateSuccess", msg, error);
      ui.notifications.error(msg);
      return { roll: null, total: null, success: false };
    }

    const total = roll.total;

    const success = (comparison === "ge")
      ? total >= target   // if comparison is "ge"
      : total <= target;  // otherwise (le or default)

    Hyp3eLogger.info("Hyp3eDice rollFormulaAndEvaluateSuccess", `${roll.formula} = ${total} vs. ${comparison} ${target}: ${success ? "Success" : "Failure"}`);

    return { roll, total, success };
  }

  /**
   * Resolve a formula that may include Math.* functions. NO DICE ROLLS (cannot be async).
   * @rollData references are resolved by Roll/evaluateSync.
   *
   * @param {string} formula
   * @param {object} rollData  // actor or item data for @refs
   * @returns {number}
   */
  static resolveFormulaWithMath(formula, rollData = {}) {
    if (typeof formula !== "string") return Number(formula) || 0;
  
    let expr = formula;

    // Regex to match Math.fn(...) including nested parentheses
    const mathPattern = /Math\.(\w+)\s*\(([^()]*|\((?:[^()]*|\([^()]*\))*\))*\)/g;

    // Normalize Math.* calls to the bare functions that Roll understands
    expr = expr.replace(/Math\.(ceil|floor|round|max|min|abs|pow|sqrt)\s*\(/gi, '$1(');

    // Foundry's Roll class natively supports @variables & ceil/floor/round/max/min/etc.
    try {
      return new Roll(expr, rollData).evaluateSync().total;
    } catch (err) {
      const msg = `Error evaluating roll formula.`;
      Hyp3eLogger.error("Hyp3eDice resolveFormulaWithMath", msg, err);
      ui.notifications.error(msg);
      return 0;
    }
  }

  /**
   * Split an arg list "a, b, c+d" into ["a", "b", "c+d"]
   *  but without breaking parentheses. Very lightweight.
   */
  static splitArgs(argString) {
    const args = [];
    let depth = 0;
    let current = "";

    for (let char of argString) {
      if (char === "," && depth === 0) {
        args.push(current.trim());
        current = "";
        continue;
      }
      if (char === "(") depth++;
      if (char === ")") depth--;
      current += char;
    }
    if (current.trim() !== "") args.push(current.trim());
    return args;
  }

  /**
   * Resolve a formula that may include Math.* functions.
   *  Dice rolls and @rollData references are resolved by Roll/evaluateSync.
   *  Safe for use OUTSIDE _prepareData().
   *
   * @param {string} formula
   * @param {object} rollData  // actor or item data for @refs
   * @returns {number}
   */
  static async resolveFormulaWithMathAsync(formula, data = {}) {
    if (!formula || typeof formula !== "string") return null;

    // Clone the string for safe manipulation
    let expanded = formula;

    // Replace @variables with data values
    expanded = expanded.replace(/@([\w.]+)/g, (match, path) => {
      const value = getProperty(data, path);
      return value != null ? value : 0;
    });

    // Find & replace dice expressions with rolled totals
    const diceRegex = /\b(\d*d\d+(?:[+-]\d+)*)\b/g;
    const matches = [...expanded.matchAll(diceRegex)];
    for (const match of matches) {
      try {
        const roll = new Roll(match[1], data)
        await roll.evaluate();
        expanded = expanded.replace(match[0], roll.total);
      } catch (err) {
        Hyp3eLogger.warn("Hyp3eDice resolveFormulaWithMathAsync", `Invalid dice expression "${match[1]}"`, err);
        // We still pass through to math evaluation attempt, below
      }
    }

    // Finally, we can attempt to evaluate math functions
    try {
      const fn = new Function("Math", `return (${expanded});`);
      const result = fn(Math);
      return Number.isFinite(result) ? result : null;
    } catch (err) {
      console.warn("Hyp3eDice resolveFormulaWithMathAsync: evaluation error", err);
      return null;
    }
  }

  /**
   * Examine actor and item data to determine the weapon mastery modifier (0, 1, or 2).
   * @param {*} actorData - the actor system data object
   * @param {*} itemData - the weapon system data object
   * @returns {Integer} masteryMod - the weapon mastery modifier (0, 1, or 2) based on actor and item data
   */
  static getWeaponMasteryMod(actorData, itemData) {
    let masteryMod = 0;
    const actorMastery = actorData?.weaponProficiencies 
      ? actorData?.weaponProficiencies.find(w => w.weapon == itemData.baseWeapon)?.mastery ?? 0 
      : 0;
    // Start with item mastery flags, then fall back to actor's mastery for that 
    //  weapon type if none are set on the item. This allows for NPCs to have mastery 
    //  flags on their weapons, while PCs can rely on their own proficiencies.
    if (itemData.wpnGrandmaster) {
      masteryMod = 2;
    } else if (itemData.wpnMaster) {
      masteryMod = 1;
    } else {
      masteryMod = actorMastery;
    }
    return masteryMod;
  }

  /**
   * Determine whether an item has an attack/damage modifier in its name.
   * @param {String} itemName - The name of the item to parse for a modifier.
   * @returns {Object} - An object with atkMod and dmgMod properties, both set to the parsed modifier value (or 0 if none found).
   */
  static _parseItemMod(itemName) {
    Hyp3eLogger.info("Hyp3eDice _parseItemMod", `Item name to parse: ${itemName}`);
    let itemData = {
      atkMod: 0,
      dmgMod: 0
    }
    // Use a regex to find the attack and damage bonus
    let mod = itemName.match(/\+(\d+)/g)
    // Log the regex results
    Hyp3eLogger.info("Hyp3eDice _parseItemMod", `Item mod regex: ${mod}`);
    // If we found a modifier, parse
    if (mod) {
      itemData.atkMod = parseInt(mod[0].replace("+", ""))
      itemData.dmgMod = parseInt(mod[0].replace("+", ""))
    } else {
      // Check for penalty, if no bonus found
      mod = itemName.match(/\-(\d+)/g)
      if (mod) {
        itemData.atkMod = parseInt(mod[0])
        itemData.dmgMod = parseInt(mod[0])
      }
    }
    // Log the parsed item data
    Hyp3eLogger.info("Hyp3eActor _parseItemMod", `Item mod data:`, itemData);
    return itemData
  }

  /**
   * Check item conditional mods and return an array of those that apply to the current actor/target.
   * @param {*} itemData - item system data (from item.system)
   * @param {*} actorData - actor/owner system data (from actor.system)
   * @param {*} targetData - actor/target system data (from target.system)
   * @returns {Array} applicableMods - Array of applicable conditional mods
   */
  static _getApplicableConditionalMods(itemData, actorData = null, targetData = null) {
    const conditionalMods = itemData?.conditionalMods || [];
    const applicableMods = [];

    for (const mod of conditionalMods) {
      Hyp3eLogger.info("Hyp3eDice _getApplicableConditionalMods", `Testing conditional mod:`, mod);
      if (!mod.condition) continue; // This should never happen!

      const condition = foundry.utils.deepClone(mod.condition);

      // No systemPath? Skip this mod
      if (!condition.systemPath || condition.systemPath === "") continue;

      // If systemPath starts with "system.", remove it for getProperty
      if (condition.systemPath.startsWith("system.")) {
        condition.systemPath = condition.systemPath.substring(7);
      }

      // Wielder or target?
      if (condition.source === "wielder") {
        if (!actorData) continue; // If no actor data, skip this mod

        const dataValue = foundry.utils.getProperty(actorData, condition.systemPath);
        if (!dataValue || dataValue === undefined) continue; // If no value found, skip this mod

        Hyp3eLogger.info("Hyp3eDice _getApplicableConditionalMods", `System path: ${condition.systemPath}, Actor value: ${dataValue}, Condition value: ${condition.value}, Operator: ${condition.operator}`);
        switch (condition.operator) {
          case "==":
            if (dataValue.toLowerCase() == condition.value.toLowerCase()) {
              applicableMods.push(mod);
            }
            break;

          case "!=":
            if (dataValue.toLowerCase() != condition.value.toLowerCase()) {
              applicableMods.push(mod);
            }
            break;

          case "incl":
            // Check if the actor's value includes the condition value (case-insensitive)
            if (dataValue.toLowerCase().includes(condition.value.toLowerCase())) {
              applicableMods.push(mod);
            }
            break;

          case "in":
            // Check if the actor's value is in the list of condition values (comma-separated, case-insensitive)
            if (condition.value.toLowerCase().split(",").includes(dataValue.toLowerCase())) {
              applicableMods.push(mod);
            }
            break;

          default:
            break;
        }

      } else {  // source === "target"
        if (!targetData) continue; // If no target data, skip this mod

        const dataValue = foundry.utils.getProperty(targetData, condition.systemPath);
        if (!dataValue || dataValue === undefined) continue; // If no value found, skip this mod

        Hyp3eLogger.info("Hyp3eDice _getApplicableConditionalMods", `System path: ${condition.systemPath}, Target value: ${dataValue}, Condition value: ${condition.value}, Operator: ${condition.operator}`);
        switch (condition.operator) {
          case "==":
            if (dataValue.toLowerCase() == condition.value.toLowerCase()) {
              applicableMods.push(mod);
            }
            break;

          case "!=":
            if (dataValue.toLowerCase() != condition.value.toLowerCase()) {
              applicableMods.push(mod);
            }
            break;

          case "incl":
            // Check if the target's value includes the condition value (case-insensitive)
            if (dataValue.toLowerCase().includes(condition.value.toLowerCase())) {
              applicableMods.push(mod);
            }
            break;

          case "in":
            // Check if the target's value is in the list of condition values (comma-separated, case-insensitive)
            if (condition.value.toLowerCase().split(",").includes(dataValue.toLowerCase())) {
              applicableMods.push(mod);
            }
            break;

          default:
            break;
        }
      }
    }

    return applicableMods;
  }

}

/**
 * Matches "23", "-5", "3.14", etc.
 * @param {string} str - the string to test
 * @returns {boolean}
 */
export function isPureNumber(str) {
  if (typeof str === "number") return true; // allow actual numbers
  return typeof str === "string" && /^-?\d+(\.\d+)?$/.test(str.trim());
}

/**
 * Rejects any string that contains the following:
 *  - Pure numbers like "10", "-3.2"
 *  - Dice expressions like "1d3", "2d6"
 *  - Actor variables like @str.atkMod or @lvl
 *  - Simple math operators like +, -, *, /, or %
 *  - JavaScript Math.* function calls
 * @param {string} str - the string to test
 * @returns {boolean}
 */
export function isPureString(str) {
  if (typeof str !== "string") return false;

  const s = str.trim();
  if (!s.length) return true; // If this happens, we capture it as an empty string

  // Reject pure numbers like "10", "-3.2"
  if (/^-?\d+(\.\d+)?$/.test(s)) return false;

  // Reject anything containing dice expressions
  if (/\d+d\d+/.test(s)) return false;

  // Reject @variables like @str.atkMod or @lvl
  if (/@[a-zA-Z_][\w.]*/.test(s)) return false;

  // Reject simple math operators
  if (/[+*%/\-]/.test(s)) return false;

  // Reject Math.* function calls
  if (/Math\.[a-zA-Z_]\w*\s*\(/.test(s)) return false;

  // If it passed all checks, it's a "pure string"
  return true;
}

// Matches dice notation: 1d6, d8, 2D10, (1d4 + 1d6), etc.
export function containsDice(str) {
  return /(^|[^a-zA-Z])\d*d\d+/i.test(str);
}

// Matches simple math, Math.* functions, or @variables but *no dice*.
export function containsMathOrVariables(str) {
  if (typeof str !== "string") return false;

  // Detect @variables
  if (/@[a-zA-Z_][\w.]*/.test(str)) return true;

  // Detect Math.* function calls, e.g. Math.ceil(x)
  if (/Math\.[a-zA-Z_]\w*\s*\(/.test(str)) return true;

  // Detect math operators or parentheses
  if (/[()+*/\-]/.test(str)) return true;

  // Detect digits (e.g. "1 + 2", "100", "2x"
  if (/\d/.test(str)) return true;

  return false;
}

/**
 * Convert any value to a safe integer for Hyperborea (attributes, hp, modifiers, etc.).
 * - Number => Math.floor() to ensure integer (preserves existing integers)
 * - String => parseInt(base 10), trimmed and commas removed (e.g. " 1,000 " => 1000)
 * - null / undefined / empty / invalid => 0
 * - Anything else (like an Object or other invalid value/property) => 0
 *
 * @param {*} value - The value to normalize to an integer
 * @param {boolean} [strict=false] - If true, throw on invalid conversions instead of returning 0
 * @returns {number} An integer (or 0)
 */
export function convertToInt(value, strict = false) {
  // Fast path: already a number
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return value;
    }
    // If it has decimals (unlikely from user input, but possible from formulas)
    const floored = Math.floor(value);
    if (strict && !Number.isInteger(value)) {
      Hyp3eLogger.warn("Hyp3eDice convertToInt", `Non-integer number truncated from ${value} to ${floored}`);
    }
    return floored;
  }

  // Null or undefined => 0
  if (value == null) {
    return 0;
  }

  // String: try parseInt
  if (typeof value === "string") {
    let trimmed = value.trim();
    if (trimmed === "") return 0;
    trimmed = trimmed.replace(/[\s,\u00A0\u202F]+/g, ""); // strip spaces, commas, NBSPs
    const num = parseInt(trimmed, 10);
    if (!isNaN(num)) {
      return num;
    }

    if (strict) {
      Hyp3eLogger.warn("Hyp3eDice convertToInt", `Cannot convert string to integer: "${value}"`);
    }
    return 0;
  }

  // Everything else (objects, booleans, arrays, etc.)
  if (strict) {
    Hyp3eLogger.warn("Hyp3eDice convertToInt", `Cannot convert value to integer: ${JSON.stringify(value)}`);
  }
  return 0;
}