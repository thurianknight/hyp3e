import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";

globalThis.Actor = class {};
globalThis.Item = class {};
globalThis.foundry = {
  applications: {
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: base => base },
    sheets: { ActorSheetV2: class {
      _onDropItem(event, item) {
        if (item.parent?.uuid === this.actor.uuid) return this._onSortItem(event, item);
      }
      _onSortItem() { return "sort"; }
      _onDragOver() {}
    } }
  },
  utils: { deepClone: structuredClone, equals: isDeepStrictEqual, objectsEqual: isDeepStrictEqual }
};
globalThis.game = { settings: { get: () => 99 }, i18n: { localize: key => key }, user: { id: "owner" } };
globalThis.CONST = { SORT_INTEGER_DENSITY: 100000 };
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.Dialog = { prompt: async () => 1 };
globalThis.ChatMessage = { create() {}, getSpeaker: () => ({}) };
const { Hyp3eActorSheetV2 } = await import("../module/sheets/actor-sheet-v2.mjs");
const { sellToMerchant, transferFromActor } = await import("../module/helpers/money.mjs");
const { SOCKET_NAME, SOCKET_EVENTS } = await import("../module/helpers/constants.mjs");

function inventory(overrides = {}) {
  const documents = new Map();
  documents.find = fn => [...documents.values()].find(fn);
  documents.filter = fn => [...documents.values()].filter(fn);
  const actor = {
    isOwner: true, ...overrides,
    items: documents, system: { money: {}, buyMultiplier: 1, sellMultiplier: 1 },
    async createEmbeddedDocuments(type, sources) { return sources.map(source => add(source)); },
    async deleteEmbeddedDocuments(type, ids) {
      const removed = ids.map(id => documents.get(id)).filter(Boolean);
      for (const doc of removed) documents.delete(doc.id);
      return removed;
    },
    async updateEmbeddedDocuments(type, changes) {
      return Promise.all(changes.map(change => documents.get(change._id).update(change)));
    }
  };
  let sequence = 0;
  function add(source = {}) {
    const id = "item" + ++sequence;
    const doc = {
      id, parent: actor, name: "Arrows", type: "item", img: "arrow.svg", sort: sequence * 1000,
      flags: {}, effects: [], ownership: {}, ...structuredClone(source),
      system: { quantity: { value: 2, max: 4, bundle: 1 }, cost: "0 gp", location: "", containerId: "", ...structuredClone(source.system) },
      toObject() {
        return structuredClone({ _id: id, name: this.name, type: this.type, img: this.img, sort: this.sort,
          system: this.system, flags: this.flags, effects: [...this.effects.values()], ownership: this.ownership,
          _stats: { lastModifiedTime: id } });
      },
      async update(changes) {
        for (const key of ["value", "max"]) {
          const path = "system.quantity." + key;
          if (path in changes) this.system.quantity[key] = changes[path];
        }
        return this;
      },
      async delete() { return (await actor.deleteEmbeddedDocuments("Item", [id]))[0]; }
    };
    doc.effects = new Set(doc.effects);
    documents.set(id, doc);
    return doc;
  }
  const sheet = Object.assign(Object.create(Hyp3eActorSheetV2.prototype), {
    actor, element: { querySelectorAll: () => [] }
  });
  function dropOn(target) {
    const classes = new Set();
    const row = { dataset: { itemId: target.id }, classList: { add: c => classes.add(c) },
      getBoundingClientRect: () => ({ top: 0, height: 10 }) };
    return { target: { closest: () => row }, clientY: 1, classes };
  }
  return { actor, add, sheet, dropOn };
}

test("dropping a weapon within a character or NPC sheet sorts it without transferring it", async () => {
  for (const type of ["character", "npc"]) {
    const { actor, sheet, add, dropOn } = inventory();
    Object.assign(actor, { type, uuid: "Actor.inventory" });
    const ordinary = add({ type: "weapon" });
    const enhanced = add({ type: "weapon", system: { atkMod: 2 } });
    assert.equal(await sheet._onDropItem(dropOn(ordinary), enhanced), "sort");
    assert.equal(actor.items.size, 2);
    assert.equal(enhanced.system.quantity.value, 2);
  }
});

test("different same-name items reorder without changing either document or showing a merge highlight", async () => {
  for (const variant of [
    { type: "weapon", system: { atkMod: 2 } }, { system: { description: "Silver arrow" } },
    { flags: { otherModule: { quality: 2 } } }, { img: "silver.svg" },
    { system: { quantity: { value: 2, max: 4, bundle: 10 } } },
    { system: { inStorage: true } }, { effects: [{ name: "Chill" }] }
  ]) {
    const { add, sheet, dropOn, actor } = inventory();
    const base = add({ type: variant.type ?? "item" }), changed = add(variant);
    const event = dropOn(base);
    sheet._draggedItemId = changed.id;
    sheet._onDragOver(event);
    assert.equal(event.classes.has("drag-target"), false);
    assert.equal(await sheet._onSortItem(event, changed), "sort");
    assert.equal(actor.items.size, 2);
    assert.equal(base.system.quantity.value, 2);
  }
});

test("matching stacks combine both counts, including an empty stack", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const target = add({ ownership: { gm: 3 } });
  const source = add({ ownership: { player: 3 }, system: { quantity: { value: 0, max: 3, bundle: 1 } } });
  const event = dropOn(target);
  sheet._draggedItemId = source.id;
  sheet._onDragOver(event);
  assert.ok(event.classes.has("drag-target"));
  await sheet._onSortItem(event, source);
  assert.deepEqual(target.system.quantity, { value: 2, max: 7, bundle: 1 });
  assert.equal(actor.items.size, 1);
});

test("items with independent effects or spell charges stay separate even when identical", async () => {
  for (const source of [{ effects: [{ name: "Protection" }] }, { system: { spellcasting: { hasSpells: true } } }]) {
    const { add, sheet, dropOn, actor } = inventory();
    const first = add(source), second = add(source);
    assert.equal(await sheet._onSortItem(dropOn(first), second), "sort");
    assert.equal(actor.items.size, 2);
  }
});

test("a denied quantity change leaves the other document alone", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const source = add(), target = add();
  source.update = target.update = async () => undefined;
  await sheet._splitItemStack(source.id);
  await sheet._onSortItem(dropOn(target), source);
  assert.equal(actor.items.size, 2);
  assert.equal(actor.items.get(source.id), source);
  assert.equal(target.system.quantity.value, 2);
});

test("two overlapping uses of the same source cannot duplicate a stack", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const source = add(), left = add(), right = add();
  await Promise.all([sheet._onSortItem(dropOn(left), source), sheet._onSortItem(dropOn(right), source)]);
  assert.equal(actor.items.size, 2);
  assert.equal(left.system.quantity.value + right.system.quantity.value, 6);
});

test("a source edited during the merge is preserved and the destination is restored", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const source = add(), target = add(), update = target.update.bind(target);
  target.update = async changes => {
    source.system.description = "New enchantment";
    return update(changes);
  };
  await sheet._onSortItem(dropOn(target), source);
  assert.equal(actor.items.size, 2);
  assert.equal(source.system.description, "New enchantment");
  assert.deepEqual(target.system.quantity, { value: 2, max: 4, bundle: 1 });
});

test("a stack with no maximum keeps that setting when split and recombined", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const source = add({ system: { quantity: { value: 2, max: null, bundle: 1 } } });
  await sheet._splitItemStack(source.id);
  const copy = actor.items.find(doc => doc !== source);
  assert.equal(copy.system.quantity.max, null);
  await sheet._onSortItem(dropOn(source), copy);
  assert.equal(actor.items.size, 1);
  assert.deepEqual(source.system.quantity, { value: 2, max: null, bundle: 1 });
});

for (const failure of ["veto", "exception"]) {
  const fail = async () => { if (failure === "veto") return []; throw Error("write failed"); };
  test("a split preserves quantity and capacity after a creation " + failure, async () => {
    const { add, sheet, actor } = inventory(), source = add();
    actor.createEmbeddedDocuments = fail;
    await sheet._splitItemStack(source.id).catch(() => {});
    assert.equal(actor.items.size, 1);
    assert.deepEqual(source.system.quantity, { value: 2, max: 4, bundle: 1 });
  });
  test("a merge preserves both stacks after a deletion " + failure, async () => {
    const { add, sheet, dropOn, actor } = inventory(), source = add(), target = add();
    actor.deleteEmbeddedDocuments = fail;
    await sheet._onSortItem(dropOn(target), source).catch(() => {});
    assert.equal(actor.items.size, 2);
    assert.deepEqual(target.system.quantity, { value: 2, max: 4, bundle: 1 });
  });
}

test("splitting then recombining preserves both counts and item properties", async () => {
  const { add, sheet, dropOn, actor } = inventory();
  const source = add({ system: { containerId: "bag", location: "Quiver", cost: "2 gp" } });
  await sheet._splitItemStack(source.id);
  const copy = actor.items.find(doc => doc !== source);
  assert.equal(copy.system.containerId, "bag");
  assert.equal(copy.system.quantity.value, 1);
  await sheet._onSortItem(dropOn(source), copy);
  assert.equal(actor.items.size, 1);
  assert.deepEqual(source.system.quantity, { value: 2, max: 4, bundle: 1 });
});

for (const operation of [sellToMerchant, transferFromActor]) {
  test(operation.name + " finds the matching stack even after a different same-name item", async () => {
    const receiver = inventory(), giver = inventory();
    const different = receiver.add({ system: { description: "Silver" } }), matching = receiver.add();
    const source = giver.add();
    await operation(receiver.actor, giver.actor, source);
    assert.equal(different.system.quantity.value, 2);
    assert.equal(matching.system.quantity.value, 3);
    assert.equal(source.system.quantity.value, 1);
  });
}

test("an owned character transfers a whole bundle to an NPC without merging different arrows", async t => {
  const giver = inventory({ type: "character", uuid: "Actor.giver" });
  const receiver = inventory({ type: "npc", uuid: "Actor.receiver" });
  const plain = receiver.add();
  const source = giver.add({ system: {
    realName: "Silver arrows", location: "Quiver", containerId: "bag", quantity: { value: 10, max: 10, bundle: 10 }
  } });
  const create = t.mock.method(receiver.actor, "createEmbeddedDocuments");
  await receiver.sheet._onDropItem(receiver.dropOn(plain), source);
  assert.equal(giver.actor.items.size, 0);
  assert.equal(plain.system.quantity.value, 2);
  const delivered = receiver.actor.items.find(item => item !== plain);
  assert.equal(delivered.system.realName, "Silver arrows");
  assert.equal(delivered.system.containerId, "");
  assert.equal(delivered.system.location, "");
  assert.deepEqual(delivered.system.quantity, { value: 10, max: 10, bundle: 10 });
  assert.deepEqual(create.mock.calls[0].arguments[2], { hyp3eInventoryCopy: true });
});

test("transferring the last unit keeps an empty merchant listing", async () => {
  const merchant = inventory({ type: "merchant" }), receiver = inventory();
  const source = merchant.add({ system: { quantity: { value: 1, max: 1, bundle: 1 } } });
  await transferFromActor(receiver.actor, merchant.actor, source);
  assert.equal(merchant.actor.items.get(source.id), source);
  assert.equal(source.system.quantity.value, 0);
  assert.equal(receiver.actor.items.size, 1);
});

function socketRequests(t) {
  const requests = [];
  game.socket = { emit(channel, request) {
    assert.equal(channel, SOCKET_NAME);
    requests.push(request);
  } };
  t.after(() => { delete game.socket; });
  return requests;
}

test("non-owner transfers request GM quantity updates for the matching stack only", async t => {
  const requests = socketRequests(t);
  const giver = inventory({ id: "giver", isOwner: false }), receiver = inventory({ id: "receiver", isOwner: false });
  const source = giver.add();
  receiver.add({ system: { description: "Silver" } });
  const matching = receiver.add();
  await transferFromActor(receiver.actor, giver.actor, source);
  assert.deepEqual(requests, [
    { type: SOCKET_EVENTS.UPDATE_ITEM_QTY, actorId: "giver", itemId: source.id, newQuantity: 1 },
    { type: SOCKET_EVENTS.UPDATE_ITEM_QTY, actorId: "receiver", itemId: matching.id, newQuantity: 3 }
  ]);
  assert.equal(source.system.quantity.value, 2);
  assert.equal(matching.system.quantity.value, 2);
});

test("non-owner transfers request GM deletion and a separate copy outside the old container", async t => {
  const requests = socketRequests(t);
  const giver = inventory({ id: "giver", isOwner: false }), receiver = inventory({ id: "receiver", isOwner: false });
  const source = giver.add({ system: {
    realName: "Silver arrows", containerId: "bag", location: "Quiver", quantity: { value: 1, max: 1, bundle: 1 }
  } });
  receiver.add();
  await transferFromActor(receiver.actor, giver.actor, source);
  const copy = source.toObject();
  Object.assign(copy.system, { containerId: "", location: "" });
  assert.deepEqual(requests, [
    { type: SOCKET_EVENTS.DELETE_ITEM, actorId: "giver", itemId: source.id },
    { type: SOCKET_EVENTS.CREATE_CHILD_DOC, actorId: "receiver", childType: "Item", childData: copy, hyp3eInventoryCopy: true }
  ]);
  assert.equal(giver.actor.items.size, 1);
  assert.equal(receiver.actor.items.size, 1);
});

test("only the active GM uses the inventory copy flag for requested Item transfers", async t => {
  globalThis.Hooks = { on() {}, once() {} };
  foundry.abstract = { TypeDataModel: class {} };
  foundry.applications.sheets.ItemSheetV2 = class {};
  const { registerHyp3eSockets } = await import("../module/hyp3e.mjs");
  let receive;
  const create = t.mock.fn();
  game.socket = { on(channel, handler) { assert.equal(channel, SOCKET_NAME); receive = handler; } };
  game.actors = new Map([["receiver", { createEmbeddedDocuments: create }]]);
  game.users = { activeGM: { id: "gm" } };
  t.after(() => { delete game.socket; delete game.actors; delete game.users; });
  registerHyp3eSockets();
  const request = {
    type: SOCKET_EVENTS.CREATE_CHILD_DOC, actorId: "receiver", childType: "Item",
    childData: { name: "Arrows" }, hyp3eInventoryCopy: true, options: { keepId: true }
  };
  await receive(request);
  assert.equal(create.mock.callCount(), 0);
  game.users.activeGM = game.user;
  await receive(request);
  assert.deepEqual(create.mock.calls[0].arguments, ["Item", [request.childData], { hyp3eInventoryCopy: true }]);
  await receive({ ...request, childType: "ActiveEffect" });
  await receive({ ...request, hyp3eInventoryCopy: "true" });
  for (const call of create.mock.calls.slice(1)) assert.equal(call.arguments[2], undefined);
});
