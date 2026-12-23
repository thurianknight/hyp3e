import { logEffectRegistry } from "../helpers/effects.mjs";
import { Hyp3eLogger } from "../helpers/logger.mjs";
import { SOCKET_NAME, SOCKET_EVENTS } from "../helpers/constants.mjs";

/**
 * @file System-level modifications to the way combat works
 */
/**
 * An extension of Foundry's Combat class that implements initiative for indivitual combatants.
 */
export class HYP3ECombat extends Combat {
  static FORMULA = "1d6";

  get #initiativePersistence() {
      return game.settings.get(game.system.id, "resetInitiative");
  }

  // ===========================================================================
  // INITIATIVE MANAGEMENT
  // ===========================================================================

  async #rollAbsolutelyEveryone() {
    await this.rollInitiative(this.combatants.map(c => c.id), { formula: (this.constructor).FORMULA });
  }


  // ===========================================================================
  // COMBAT LIFECYCLE MANAGEMENT
  // ===========================================================================

  async startCombat() {
    await super.startCombat();
    if (this.#initiativePersistence !== "reset") {
      await this.#rollAbsolutelyEveryone();
    }

    // Set the deferDefeat flag
    if (game.settings.get(game.system.id, "resolveDeathAtRoundEnd")) {
      await this.setFlag("hyp3e", "deferDefeat", true);
    }

    // Log the combat object
    Hyp3eLogger.info("HYP3ECombat startCombat", `Combat Started:`, this);
    return this;
  }

  async endCombat() {
    // Remove combat options from all combatants
    await this._removeCombatOptions();

    // This will cycle through all combatants for active effects
    await this._refreshAndCleanupEffects("combatEnd", this);

    // Cleanup the combat object
    await super.endCombat();
  }

  async _onStartRound(context) {
    // Reset the deferDefeat flag - is this needed?
    if (game.settings.get(game.system.id, "resolveDeathAtRoundEnd")) {
      await this.setFlag("hyp3e", "deferDefeat", true);
    }
    // Cycle through all combatants and process individually, if needed
    for (const combatant of this.combatants) {
      // Placeholder, nothing here for now
    }
    // Log the current round and time
    const currTime = game.hyp3e.calendar.formatTime(game.hyp3e.calendar.getCurrentTime());
    Hyp3eLogger.info("HYP3ECombat _onStartRound", `Round ${this.round}, world time ${currTime}`);

    await super._onStartRound(context);
  }

  async _onEndRound(context) {
    Hyp3eLogger.info("HYP3ECombat _onEndRound", `End-round data:`, this)

    // Remove combat options from all combatants
    await this._removeCombatOptions();

    // Do we need to apply unconscious or dead statuses?
    const resolveDeathAtRoundEnd = game.settings.get(game.system.id, "resolveDeathAtRoundEnd");
    if (resolveDeathAtRoundEnd) {
      await this.unsetFlag("hyp3e", "deferDefeat");
      // Cycle through all combatants and update status
      for (const combatant of this.combatants) {
        await combatant.updateStatus();
      }
    }

    // Time has already advanced at this point, so log it
    const newTime = game.hyp3e.calendar.formatTime(game.hyp3e.calendar.getCurrentTime());
    Hyp3eLogger.info("HYP3ECombat _onEndRound", `Game time advanced by 10 seconds. New time: ${newTime}`);

    // Reset/keep initiative
    switch(this.#initiativePersistence) {
      case "reset":
        this.resetAll();
        break;
      case "reroll":
        // this.#rollAbsolutelyEveryone();
        // Revert to 'reset' since we have removed the reroll option from config
        this.resetAll();
        break;
      case "keep":
        // Do nothing
        break;
      default:
        break;
    }
    // As of Foundry v13, super._onEndRound() actually does nothing, it's just a placeholder
    await super._onEndRound(context);
    // await this.activateCombatant(0)
  }

  async _onStartTurn(combatant, context) {
    await super._onStartTurn(combatant, context);
    // Log the combatant whose turn is starting
    // Hyp3eLogger.info("HYP3ECombat _onStartTurn", `Start-turn data for ${combatant.name}:`, combatant)
  }

  async _onEndTurn(combatant, context) {
    await super._onEndTurn(combatant, context);

    // Log the combatant whose turn is ending
    Hyp3eLogger.info("HYP3ECombat _onEndTurn", `End-turn data for ${combatant.name}:`, combatant)

    if (foundry.utils.isNewerVersion(game.version, "13")) {
      // Clear the movement history to prevent any movement restrictions on its next turn
      combatant.clearMovementHistory();
    }

    if (!combatant?.actor) {
      Hyp3eLogger.warn("HYP3ECombat _onEndTurn", `Combatant has no actor, cannot process temporary effects!`);
      return;
    }

    // Do we need to apply unconscious or dead statuses right away?
    const resolveDeathAtRoundEnd = game.settings.get(game.system.id, "resolveDeathAtRoundEnd");

    // Process temporary effects and items, update combatant status
    const actor = combatant.actor;

    // Process persistent damage and other temporary effects
    Hyp3eLogger.info("HYP3ECombat _onEndTurn", `Processing ${actor.displayName} temporary effects...`);
    await actor.processTemporaryEffects(1);

    // Update duration and expiration on effects, delete if expired
    await this._refreshAndCleanupEffects("turnEnd", combatant.combat, combatant);

    // Update duration and expiration on temporary items
    Hyp3eLogger.info("HYP3ECombat _onEndTurn", `Processing ${actor.displayName} temporary items...`);
    await actor.processTemporaryItems(1);

    // Update actor health statuses if mode is "immediate" and not "at round end"
    if (!resolveDeathAtRoundEnd) {
      await combatant.updateStatus();
    }
  }

  async activateCombatant(turn) {
    if (game.user.isGM) {
      await game.combat.update({ turn });
    }
  }

  async resetAll() {
    // Reset combat actions on all actors
    const updates = this.combatants.map(
      (c) => ({ _id: c.id,
        "flags.hyp3e.isMelee": null,
        "flags.hyp3e.isMissile": null,
        "flags.hyp3e.isMagic": null,
        "flags.hyp3e.isMovement": null,
        "flags.hyp3e.isOther": null,
        "flags.hyp3e.isDelayed": null,
        "flags.hyp3e.initRoll": null,
        initRoll: null,
        initiative: null,
        // meleeInit: null,
        // missileInit: null,
        // magicInit: null,
        // moveInit: null,
        // otherInit: null,
        // delayedInit: null,
        // statusInit: null,
        // defeatedInit: null
      })
    )
    await this.updateEmbeddedDocuments("Combatant", updates);

    // Reset turn init rolls in combat
    this.turns.forEach(t => {
      t.initRoll = null
    })
    const turnUpdates = this.turns.map(
      (t) => ({ 
        _id: t.id, 
        initRoll: null
      })
    )
    await this.updateEmbeddedDocuments("Combatant", turnUpdates);

    // Reset group initiatives, if needed
    const initiativeMap = this.groupInitiativeScores
    for (const initGroup in this.combatantsByGroup) {
      initiativeMap.set(initGroup, null)
    }
    await this.update({initiativeMap})

    // Try again with the main reset
    await super.resetAll()
  }

  async _removeCombatOptions() {
    Hyp3eLogger.info("HYP3ECombat _removeCombatOptions", `Removing declared combat options from combatants...`);
    // Clean all combatant-actors
    for (const c of this?.combatants || []) {
      if (c.actor) {
        const combatOptions = c.actor.system?.combatOptions ?? [];
        // Only update if there is something to clear out
        if (Array.isArray(combatOptions) && combatOptions.length > 0) {
          await c.actor.update({ "system.combatOptions": [] });
        }
      }
    }
  }

  /**
   * Update effect timers and remove if expired
   */
  async _refreshAndCleanupEffects(event, combat = null, combatant = null) {
    Hyp3eLogger.info("HYP3ECombat _refreshAndCleanupEffects", `Event: ${event} | Combatant: ${combatant?.name ?? "(all)"}`);
    const actor = combatant?.actor;

    // v13 process is very simple
    if (!ActiveEffect?.registry) {
      if (actor && event === "turnEnd") {
        await actor.advanceTempEffectsTimer(1);
      }
      return;
    }

    /**
     * v14+ from here on...
     */

    // Log the AE registry
    // logEffectRegistry();

    const context = { combat };
    if (combatant && (event === "turnStart" || event === "turnEnd")) {
      context.combatant = combatant;
    }
    // Limit to this actor when possible
    if (actor) {
      context.actors = new Set([actor]);
      await ActiveEffect.registry.addFromParent(actor);
    }

    // Refresh the AE registry
    try {
      await ActiveEffect.registry.refresh(event, context);
      const msg = combatant ? `Refreshing ActiveEffect registry with event "${event}", combatant ${combatant.name}` : `Refreshing ActiveEffect registry with event "${event}"`;
      Hyp3eLogger.info("HYP3ECombat _refreshAndCleanupEffects", msg);
    } catch (err) {
      Hyp3eLogger.info("HYP3ECombat _refreshAndCleanupEffects", `Registry refresh failed for event ${event}`, err);
    }

    // Cleanup – only on the relevant actor(s)
    if (actor) {
      Hyp3eLogger.info("HYP3ECombat _refreshAndCleanupEffects", `${actor.name} effects:`, actor.effects);
      // The timer method also handles expiration and deletion
      await actor.advanceTempEffectsTimer(1);
    } else {
      // Clean all actors if combat is ending
      if (event == "combatEnd") {
        for (const c of combat?.combatants || []) {
          if (c.actor) {
            // The timer method also handles expiration and deletion
            await c.actor.advanceTempEffectsTimer(1);
          }
        }
      }
    }
  }
}