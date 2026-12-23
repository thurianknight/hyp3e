import assert from "node:assert/strict";
import test from "node:test";
import { Hyp3eDice } from "../module/dice/dice.mjs";

globalThis.game = { settings: { get: () => 99 } };
globalThis.Actor = class {};
globalThis.Item = class {};
globalThis.ActiveEffect = class {};
globalThis.canvas = {};
globalThis.CONFIG = { HYP3E: { damageTypes: {}, damageTypeIcons: {} } };
globalThis.ChatMessage = { getSpeaker() {} };
globalThis.Roll = class {
  static validate() { return true; }
  terms = [{}];
};
globalThis.foundry = {
  applications: {
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: cls => cls },
    handlebars: { renderTemplate() {} }
  },
  dice: { terms: { OperatorTerm: class {} } },
  utils: {
    deepClone: structuredClone,
    getProperty: (object, path) => path.split(".").reduce((value, key) => value?.[key], object)
  }
};
const { Hyp3eActor } = await import("../module/documents/actor.mjs");

function matches(condition, wielder, target) {
  const mod = { condition: Object.freeze(condition) };
  return Hyp3eDice._getApplicableConditionalMods({ conditionalMods: [mod] }, wielder, target).length === 1;
}

for (const source of ["wielder", "target"]) {
  test(`${source} conditions compare text, numbers and booleans without editing the weapon`, () => {
    const actor = { details: { kind: "Undead" }, ac: 0, flying: false, level: 3, active: true };
    const actors = source === "wielder" ? [actor, null] : [null, actor];
    for (const [systemPath, operator, value] of [
      ["system.details.kind", "==", "undead"], ["details.kind", "!=", "human"],
      ["details.kind", "incl", "DEAD"], ["details.kind", "in", "human, Undead"],
      ["level", "==", "3"], ["active", "==", "true"], ["ac", "==", "0"], ["flying", "==", false]
    ]) {
      assert.equal(matches({ source, systemPath, operator, value }, ...actors), true);
    }
  });

  test(`${source} conditions skip missing or structured fields even for inequality`, () => {
    const actor = { details: {}, none: null, list: [], blank: "" };
    const actors = source === "wielder" ? [actor, null] : [null, actor];
    for (const systemPath of ["phenotype", "blank", "details", "none", "list", "", undefined]) {
      assert.equal(matches({ source, systemPath, operator: "!=", value: "Undead" }, ...actors), false);
    }
    assert.equal(matches({ source, systemPath: "name", operator: "!=", value: null },
      { name: "A" }, { name: "B" }), false);
  });
}

function attackFixture(thrown = false) {
  const writes = [];
  const item = {
    id: "weapon", type: "weapon", getFlag() {}, setFlag: (...args) => writes.push(args),
    system: { itemType: "weapon", formula: "1d20", damage: "1d6", missile: true,
      usesAmmo: !thrown, isConsumable: thrown, quantity: { value: 2 } }
  };
  const ammo = { id: "arrow", system: {
    quantity: { value: 1 }, realName: "Arrow +1", damage: "1d8", dmgType: "fire",
    conditionalMods: [{ attack: 2, damage: 3, dmgFormula: "1d10",
      condition: { source: "target", systemPath: "system.ac.value", operator: "==", value: "3" } }]
  } };
  const target = { actor: { system: { ac: { value: 3 } } } };
  const actor = Object.assign(new Hyp3eActor(), {
    items: new Map([[item.id, item], [ammo.id, ammo]]),
    getRollData: () => ({ fa: 0 }), getActorTokenInfo: () => ({}),
    _getAttackerDetails: () => ({}), _getItemDetails: () => ({ item, itemData: item.system }),
    _getTargetDetails: () => ({ target, targetData: {} }),
    _prepareRangeData: () => ({ rangeMessages: [] }), _getCarriedAmmo: () => [],
    _getCombatOptions: () => ({}), _getCombatantSitMods: () => ({}),
    _showRollDialog: () => ({ ammunition: thrown ? null : ammo.id }),
    _executeRoll: formula => ({ atkRoll: { formula, toMessage() {} }, naturalRoll: 12 }),
    _determineHitResult: () => ({ hit: true }),
    updateEmbeddedDocuments: (_, [update]) => writes.push(update)
  });
  return { actor, ammo, target, writes, attack: () => actor.rollAttackOrSpell({ roll: "1d20" }) };
}

test("conditional ammunition supplies attack, damage dice and type, then spends one arrow", async t => {
  const chat = t.mock.method(foundry.applications.handlebars, "renderTemplate");
  const { attack, writes } = attackFixture();
  assert.equal((await attack()).formula, "1d20 + 2 + 0");
  const { primary } = chat.mock.calls[0].arguments[1].dmgObj;
  assert.equal(primary.formula, "1d10 + 3");
  assert.equal(primary.damageGroups[0].dmgType, "fire");
  assert.deepEqual(writes, [{ _id: "arrow", "system.quantity.value": 0 }, ["hyp3e", "usedAmmoId", "arrow"]]);
});

test("missing target fields retain ordinary magic ammunition bonuses and damage", async t => {
  const chat = t.mock.method(foundry.applications.handlebars, "renderTemplate");
  const { target, attack } = attackFixture();
  delete target.actor.system.ac;
  assert.equal((await attack()).formula, "1d20 + 1 + 0");
  assert.equal(chat.mock.calls[0].arguments[1].dmgObj.primary.formula, "1d8 + 1");
});

test("empty ammunition contributes no bonuses and leaves the previous selection alone", async t => {
  const chat = t.mock.method(foundry.applications.handlebars, "renderTemplate");
  const { ammo, attack, writes } = attackFixture();
  ammo.system.quantity.value = 0;
  assert.equal((await attack()).formula, "1d20 + 0");
  assert.equal(chat.mock.calls[0].arguments[1].dmgObj.primary.formula, "1d6");
  assert.deepEqual(writes, []);
});

test("a completed throw spends the weapon once without setting an ammunition flag", async () => {
  const { attack, writes } = attackFixture(true);
  await attack();
  assert.deepEqual(writes, [{ _id: "weapon", "system.quantity.value": 1 }]);
});

test("a failed roll spends neither ammunition nor a thrown weapon", async () => {
  for (const thrown of [true, false]) {
    const { actor, ammo, attack, writes } = attackFixture(thrown);
    ammo.system.conditionalMods = [];
    actor._executeRoll = () => ({ atkRoll: null });
    assert.equal(await attack(), null);
    assert.deepEqual(writes, []);
  }
});

test("damage preparation failure leaves the arrow and selected ammunition flag untouched", async () => {
  const { actor, ammo, attack, writes } = attackFixture();
  ammo.system.conditionalMods = [];
  actor._prepareDamageFormulas = () => { throw new Error("damage failed"); };
  await assert.rejects(attack, /damage failed/);
  assert.deepEqual(writes, []);
});
