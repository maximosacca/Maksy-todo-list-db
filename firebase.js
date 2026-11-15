// Acceso a Firestore. Todas las operaciones se hacen por `docId`
// (el ID real del documento) para evitar una query extra por cada acción.

const db = firebase.firestore();
const MAX_BATCH = 450; // Firestore permite 500 operaciones por batch

async function run(context, fn) {
    try {
        return await fn();
    } catch (error) {
        console.error(context, error);
        throw error instanceof Error ? error : new Error(context, { cause: error });
    }
}

function chunk(array, size) {
    const chunks = [];
    for (let i = 0; i < array.length; i += size) {
        chunks.push(array.slice(i, i + size));
    }
    return chunks;
}

// ---------- Tareas ----------

export function insert(item) {
    return run("No se pudo crear la tarea", async () => {
        const ref = await db.collection("todos").add(item);
        return ref.id;
    });
}

export function getItems(uid) {
    return run("No se pudieron obtener las tareas", async () => {
        const snapshot = await db.collection("todos").where("userid", "==", uid).get();
        return snapshot.docs.map((doc) => ({ ...doc.data(), docId: doc.id }));
    });
}

export function updateTask(docId, data) {
    return run("No se pudo actualizar la tarea", async () => {
        if (!docId) throw new Error("Tarea sin docId");
        await db.collection("todos").doc(docId).update(data);
    });
}

export function deleteItem(docId) {
    return run("No se pudo borrar la tarea", async () => {
        if (!docId) throw new Error("Tarea sin docId");
        await db.collection("todos").doc(docId).delete();
    });
}

// Actualiza los mismos campos en varias tareas (mover de día / de card).
export function updateItems(docIds, data) {
    return run("No se pudieron actualizar las tareas", async () => {
        const refs = docIds
            .filter(Boolean)
            .map((id) => db.collection("todos").doc(id));
        for (const group of chunk(refs, MAX_BATCH)) {
            const batch = db.batch();
            group.forEach((ref) => batch.update(ref, data));
            await batch.commit();
        }
    });
}

// Migración: tareas creadas antes de las cards pasan a la card indicada.
export function assignOrphanTasks(uid, cardId) {
    return run("No se pudieron migrar las tareas", async () => {
        const snapshot = await db.collection("todos").where("userid", "==", uid).get();
        const orphans = [];
        snapshot.forEach((doc) => {
            const data = doc.data();
            if (data.cardId === undefined) {
                orphans.push({ ref: doc.ref, dayOfWeek: data.dayOfWeek ?? new Date().getDay() });
            }
        });
        for (const group of chunk(orphans, MAX_BATCH)) {
            const batch = db.batch();
            group.forEach(({ ref, dayOfWeek }) => batch.update(ref, { cardId, dayOfWeek }));
            await batch.commit();
        }
        return orphans.length;
    });
}

// ---------- Cards ----------

export function insertCard(card) {
    return run("No se pudo crear la card", async () => {
        const ref = await db.collection("cards").add(card);
        return ref.id;
    });
}

export function getCards(uid) {
    return run("No se pudieron obtener las cards", async () => {
        const snapshot = await db.collection("cards").where("userid", "==", uid).get();
        return snapshot.docs.map((doc) => ({ ...doc.data(), docId: doc.id }));
    });
}

export function updateCard(docId, data) {
    return run("No se pudo actualizar la card", async () => {
        if (!docId) throw new Error("Card sin docId");
        await db.collection("cards").doc(docId).update(data);
    });
}

// Borra la card y todas sus tareas.
export function deleteCard(card, uid) {
    return run("No se pudo borrar la card", async () => {
        if (!card?.docId) throw new Error("Card sin docId");
        const snapshot = await db
            .collection("todos")
            .where("cardId", "==", card.id)
            .where("userid", "==", uid)
            .get();
        for (const group of chunk(snapshot.docs, MAX_BATCH)) {
            const batch = db.batch();
            group.forEach((doc) => batch.delete(doc.ref));
            await batch.commit();
        }
        await db.collection("cards").doc(card.docId).delete();
    });
}
