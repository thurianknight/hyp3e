// Serialize confirmed purchases across clients. Foundry v13 doesn't expose the sender
// to query handlers, so the issuing client keeps the write operation and its permissions.
const QUEUE = "hyp3e.queuePurchase";
const CONFIRM = "hyp3e.confirmPurchase";
const pending = new Map();
let lastPurchase = Promise.resolve();

function serially(operation) {
    const next = lastPurchase.then(operation);
    lastPurchase = next.catch(() => {});
    return next;
}

function coordinator() {
    return game.users.activeGM ?? game.users.getDesignatedUser(user => user.active);
}

export function registerPurchaseQueries() {
    CONFIG.queries[QUEUE] = ({ userId, requestId }) => {
        if (game.user !== coordinator()) throw Error("The checkout coordinator changed. Please try again.");
        return serially(() => game.users.get(userId).query(CONFIRM, { requestId }));
    };
    CONFIG.queries[CONFIRM] = ({ requestId }) => {
        const operation = pending.get(requestId);
        if (!operation) throw Error("This purchase is no longer pending.");
        pending.delete(requestId);
        return operation();
    };
}

export async function queuePurchase(operation) {
    const user = coordinator();
    if (user === game.user) return serially(operation);
    const requestId = foundry.utils.randomID();
    pending.set(requestId, operation);
    try {
        return await user.query(QUEUE, { userId: game.user.id, requestId });
    } finally {
        pending.delete(requestId);
    }
}
