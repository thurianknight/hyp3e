import assert from "node:assert/strict";
import test from "node:test";

globalThis.Actor = class {};
globalThis.Item = class {};
globalThis.ActiveEffect = class {};
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: cls => cls } } };
globalThis.game = { version: "13.351", settings: { get: () => 99 }, user: { id: "gm" } };
globalThis.CONFIG = { time: { roundTime: 10 } };
globalThis.ChatMessage = { create() {}, getSpeaker() {} };
globalThis.Roll = class { constructor(formula) { this.total = Number(formula); } async evaluate() {} };
const { Hyp3eActor } = await import("../module/documents/actor.mjs");

function effect(rounds, damage = "1", extra = {}) {
  return {
    isTemporary: true, duration: {},
    getFlag: (scope, key) => scope === "hyp3e" && key === "remainingRounds" ? rounds : undefined,
    changes: damage ? [{ key: "system.tempPersistentDamage", value: damage }] : [], ...extra
  };
}

function setup(effects) {
  const actor = new Hyp3eActor();
  let hp = 40;
  const timerCalls = [], itemCalls = [];
  Object.assign(actor, {
    effects, allApplicableEffects: () => effects,
    applyHealthChange: async amount => { hp -= amount; },
    advanceTempEffectsTimer: async rounds => { timerCalls.push(rounds); },
    processTemporaryItems: async rounds => { itemCalls.push(rounds); },
    updateEmbeddedDocuments: async () => {}
  });
  return { actor, hp: () => hp, timerCalls, itemCalls };
}

test("six rounds of damage and a harmless effect advance every timer once", async () => {
  const f = setup([effect(120), effect(120, null)]);
  await f.actor.advanceTime(6);
  assert.equal(f.hp(), 34);
  assert.deepEqual(f.timerCalls, [6]);
  assert.deepEqual(f.itemCalls, [6]);
});

for (const durations of [[1, 6], [6, 1]]) {
  test(`each effect uses its own remaining rounds in order ${durations}`, async () => {
    const f = setup(durations.map(rounds => effect(rounds)));
    await f.actor.processTemporaryEffects(6);
    assert.equal(f.hp(), 33);
  });
}

test("disabled, permanent and expired effects cannot shorten or add to another effect", async () => {
  const f = setup([effect(1, "1", { disabled: true }), effect(1, "1", { isTemporary: false }),
    effect(0), effect(6, "1", { duration: { remaining: 0 } }), effect(6)]);
  await f.actor.processTemporaryEffects(6);
  assert.equal(f.hp(), 34);
});

test("a partial interval uses the live time left even with a stale or missing rounds flag", async () => {
  for (const flag of [undefined, 60]) {
    const f = setup([effect(flag, "1", { duration: { secondsRemaining: 20 } })]);
    await f.actor.processTemporaryEffects(6);
    assert.equal(f.hp(), 38);
  }
});

test("the default combat call processes one round and an explicit zero processes none", async () => {
  const f = setup([effect(6)]);
  await f.actor.processTemporaryEffects();
  await f.actor.processTemporaryEffects(0);
  assert.equal(f.hp(), 39);
});

test("seconds-based v13 effects stop when their remaining time runs out", async () => {
  const f = setup([effect(20, "1", { duration: { type: "seconds", remaining: 20 } })]);
  await f.actor.processTemporaryEffects(6);
  assert.equal(f.hp(), 38);
});

test("the chat breakdown reports each effect's damage separately", async t => {
  const messages = t.mock.method(ChatMessage, "create");
  const f = setup([effect(1, "fire,2"), effect(3, "cold,1")]);
  await f.actor.processTemporaryEffects(6);
  assert.equal(f.hp(), 35);
  assert.equal(messages.mock.callCount(), 1);
  const { content } = messages.mock.calls[0].arguments[0];
  assert.match(content, /takes 2 fire damage/);
  assert.match(content, /takes 3 cold damage/);
});
