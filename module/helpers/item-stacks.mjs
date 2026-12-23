/** Compare saved item properties, ignoring record bookkeeping and the counts being combined. */
function stackProperties(item) {
  const source = item.toObject();
  delete source._id;
  delete source._stats;
  delete source.sort;
  // Embedded items inherit actor permissions. Foundry records the creating user on each new copy.
  delete source.ownership;
  delete source.system.quantity.value;
  if (source.system.quantity.max !== null) delete source.system.quantity.max;
  return source;
}

// A transferred item arrives outside its previous owner's container.
export function clearItemContainer(source) {
  if ("containerId" in source.system) source.system.containerId = "";
  if ("location" in source.system) source.system.location = "";
}

export function canStackItems(target, incoming) {
  if (!target || !incoming || target === incoming || target.name !== incoming.name || target.type !== incoming.type) return false;
  for (const item of [target, incoming]) {
    if (!item.system.quantity || item.type === "container" || item.system.isContainer) return false;
    // Effects and spell charges belong to individual items.
    if (item.effects.size || item.system.spellcasting?.hasSpells) return false;
  }
  const equals = foundry.utils.equals ?? foundry.utils.objectsEqual;
  const incomingProperties = stackProperties(incoming);
  if (target.parent !== incoming.parent) clearItemContainer(incomingProperties);
  return equals(stackProperties(target), incomingProperties);
}

const pendingStacks = new WeakSet();

/** Change the count, then create or delete the other stack. A hook can veto either write. */
export async function updateItemStack(item, value, max, finish, sourceItem = item) {
  if (pendingStacks.has(item) || pendingStacks.has(sourceItem)) return;
  pendingStacks.add(item);
  pendingStacks.add(sourceItem);
  const previous = { ...item.system.quantity };
  const changed = previous.value !== value || previous.max !== max;
  const setCounts = (value, max) => item.update({ "system.quantity.value": value, "system.quantity.max": max });
  try {
    if (changed && !await setCounts(value, max)) return;
    let completed = false;
    try {
      completed = (await finish()).length > 0;
    } finally {
      if (!completed && changed) {
        if (item.system.quantity.value !== value || item.system.quantity.max !== max || !await setCounts(previous.value, previous.max)) {
          throw new Error(`Could not restore the stack of ${item.name}. Check its quantity before retrying.`);
        }
      }
    }
  } finally {
    pendingStacks.delete(item);
    pendingStacks.delete(sourceItem);
  }
}
