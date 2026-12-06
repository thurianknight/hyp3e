import assert from "node:assert/strict";
import test from "node:test";
import { Hyp3eDice } from "../module/dice/dice.mjs";

globalThis.game = { settings: { get: () => 99 } };
globalThis.foundry = {
  utils: { getProperty: (object, path) => path.split(".").reduce((value, key) => value?.[key], object) }
};

function matches(condition, wielder, target) {
  const mod = { condition: Object.freeze(condition) };
  return Hyp3eDice._getApplicableConditionalMods({ conditionalMods: [mod] }, wielder, target).length === 1;
}

for (const source of ["wielder", "target"]) {
  test(`${source} conditions compare text, numbers and booleans without editing the weapon`, () => {
    const actor = { details: { kind: "Undead" }, ac: 0, flying: false };
    const actors = source === "wielder" ? [actor, null] : [null, actor];
    for (const [systemPath, operator, value] of [
      ["system.details.kind", "==", "undead"], ["details.kind", "!=", "human"],
      ["details.kind", "incl", "DEAD"], ["details.kind", "in", "human, Undead"],
      ["ac", "==", "0"], ["flying", "==", false]
    ]) {
      assert.equal(matches({ source, systemPath, operator, value }, ...actors), true);
    }
  });

  test(`${source} conditions skip missing or structured fields even for inequality`, () => {
    const actor = { details: {}, none: null, list: [] };
    const actors = source === "wielder" ? [actor, null] : [null, actor];
    for (const systemPath of ["phenotype", "details", "none", "list", "", undefined]) {
      assert.equal(matches({ source, systemPath, operator: "!=", value: "Undead" }, ...actors), false);
    }
    assert.equal(matches({ source, systemPath: "name", operator: "!=", value: null },
      { name: "A" }, { name: "B" }), false);
  });
}
