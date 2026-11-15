import { login, logout } from "./auth.js"
import { getUUID } from "./utils.js"
import {
    insert,
    getItems,
    updateTask,
    deleteItem,
    updateItems,
    insertCard,
    getCards,
    updateCard,
    deleteCard,
    assignOrphanTasks
} from "./firebase.js"

// Limpieza única: las versiones anteriores guardaban las credenciales de
// Habitica en localStorage. Se eliminan para no dejar el token almacenado.
try {
    localStorage.removeItem("habitica-credentials")
} catch {
    // El navegador puede bloquear el almacenamiento; no es crítico.
}

// ---------- Referencias del DOM ----------

const userInfo = document.querySelector("#user-info")
const appMain = document.querySelector("#app-main")
const appError = document.querySelector("#app-error")
const appErrorText = document.querySelector("#app-error-text")
const appErrorRetry = document.querySelector("#app-error-retry")

const activityInput = document.querySelector("#activity-input")
const activityButton = document.querySelector(".activity-button")
const activityList = document.querySelector(".activity-list")
const activityDialog = document.querySelector(".activityDialog")
const editableInput = document.querySelector("#editable-activity-input")
const editableButton = document.querySelector(".editable-activity-button")
const editableLinkInput = document.querySelector("#editable-link-input")

const buttonLogin = document.querySelector("#button-login")
const buttonLogout = document.querySelector("#button-logout")
const closingModalButton = document.querySelector("#close-dialog")

const dayTabsContainer = document.querySelector("#day-tabs")
const dayTabButtons = document.querySelectorAll(".day-tab")

const cardChips = document.querySelector("#card-chips")
const buttonNewCard = document.querySelector("#button-new-card")
const buttonCardSettings = document.querySelector("#button-card-settings")
const cardDialog = document.querySelector("#card-dialog")
const cardDialogTitle = document.querySelector("#card-dialog-title")
const cardNameInput = document.querySelector("#card-name-input")
const cardDayChecks = document.querySelectorAll(".day-checks input")
const cardSaveButton = document.querySelector("#card-save-button")
const cardDeleteButton = document.querySelector("#card-delete-button")
const closeCardDialog = document.querySelector("#close-card-dialog")
const cardTitleText = document.querySelector("#card-title-text")

const moveDialog = document.querySelector("#move-dialog")
const moveCardField = document.querySelector("#move-card-field")
const moveDayField = document.querySelector("#move-day-field")
const moveCardSelect = document.querySelector("#move-card-select")
const moveDaySelect = document.querySelector("#move-day-select")
const moveSaveButton = document.querySelector("#move-save-button")
const closeMoveDialog = document.querySelector("#close-move-dialog")
const nextDayButton = document.querySelector("#button-next-day")

const taskMenu = document.querySelector("#task-menu")
const dayProgress = document.querySelector("#day-progress")
const progressText = document.querySelector("#day-progress-text")
const progressBar = document.querySelector("#progress-bar")
const progressFill = document.querySelector("#progress-fill")
const toast = document.querySelector("#toast")

const inputError = document.querySelector("#input-error")
const editError = document.querySelector("#edit-error")
const cardError = document.querySelector("#card-error")

// ---------- Estado ----------

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] // Lun a Dom (getDay() devuelve 0 para domingo)
const DAY_SHORT = { 1: "Lun", 2: "Mar", 3: "Mié", 4: "Jue", 5: "Vie", 6: "Sáb", 0: "Dom" }
const DAY_LONG = { 1: "Lunes", 2: "Martes", 3: "Miércoles", 4: "Jueves", 5: "Viernes", 6: "Sábado", 0: "Domingo" }

let currentUser = null
let initialized = false
let initializing = false
let tasks = []
let editableTask = null
let selectedDay = new Date().getDay()
let cards = []
let selectedCardId = null
let editingCardId = null // null = creando una card nueva
let movingTaskId = null
let menuTask = null
let menuButton = null
let toastTimer = null
let busy = false

// ---------- Utilidades de UI ----------

function showToast(message) {
    toast.textContent = message
    toast.classList.remove("hidden")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.classList.add("hidden"), 2500)
}

function showFormError(element, message) {
    element.textContent = message
    element.classList.remove("hidden")
    clearTimeout(element._timer)
    element._timer = setTimeout(() => element.classList.add("hidden"), 2000)
}

function clearFormError(element) {
    clearTimeout(element._timer)
    element.classList.add("hidden")
    element.textContent = ""
}

function showAppError(message) {
    appErrorText.textContent = message
    appError.classList.remove("hidden")
}

function hideAppError() {
    appError.classList.add("hidden")
    appErrorText.textContent = ""
}

function isHttpUrl(value) {
    try {
        const url = new URL(value)
        return url.protocol === "http:" || url.protocol === "https:"
    } catch {
        return false
    }
}

function activeDaysOf(card) {
    return Array.isArray(card?.activeDays) ? card.activeDays : []
}

// "" = sin link, null = link inválido. Solo se aceptan http/https.
function normalizeLink(value) {
    const raw = value.trim()
    if (raw === "") return ""
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
    try {
        const url = new URL(withScheme)
        if (url.protocol !== "http:" && url.protocol !== "https:") return null
        return url.href
    } catch {
        return null
    }
}

// ---------- Sesión ----------

firebase.auth().onAuthStateChanged((user) => {
    if (user) {
        // Evita recargar todo en cada refresh de token.
        if (currentUser?.uid === user.uid && initialized) return
        currentUser = user
        initialized = true
        init()
    } else {
        currentUser = null
        initialized = false
        hideUI()
    }
})

function renderUserInfo() {
    userInfo.replaceChildren()
    if (currentUser.photoURL && isHttpUrl(currentUser.photoURL)) {
        const img = document.createElement("img")
        img.src = currentUser.photoURL
        img.alt = ""
        img.width = 32
        img.height = 32
        img.referrerPolicy = "no-referrer"
        img.addEventListener("error", () => img.remove(), { once: true })
        userInfo.appendChild(img)
    }
    const name = document.createElement("span")
    name.textContent = currentUser.displayName || "Usuario"
    userInfo.appendChild(name)
}

function showAppUI() {
    buttonLogin.classList.add("hidden")
    buttonLogout.classList.remove("hidden")
    appMain.classList.remove("hidden")
    userInfo.classList.remove("hidden")
}

function hideUI() {
    buttonLogin.classList.remove("hidden")
    buttonLogout.classList.add("hidden")
    appMain.classList.add("hidden")
    userInfo.classList.add("hidden")
    userInfo.replaceChildren()
    activityList.replaceChildren()
    cardChips.replaceChildren()
    cardTitleText.textContent = "To-Do List"
    appError.classList.add("hidden")
    closeTaskMenu()
    clearTimeout(toastTimer)
    toast.classList.add("hidden")
    tasks = []
    cards = []
    selectedCardId = null
    editingCardId = null
    movingTaskId = null
    editableTask = null
}

async function init() {
    if (initializing || !currentUser) return
    initializing = true
    appMain.setAttribute("aria-busy", "true")
    try {
        hideAppError()
        showAppUI()
        renderUserInfo()
        const cardsOk = await loadCards()
        const tasksOk = await loadTask()
        if (cardsOk && tasksOk) hideAppError()
    } finally {
        appMain.removeAttribute("aria-busy")
        initializing = false
    }
}

appErrorRetry.addEventListener("click", () => {
    hideAppError()
    init()
})

buttonLogin.addEventListener("click", async () => {
    buttonLogin.disabled = true
    try {
        await login()
    } catch {
        showToast("No se pudo iniciar sesión")
    } finally {
        buttonLogin.disabled = false
    }
})

buttonLogout.addEventListener("click", async () => {
    try {
        await logout()
    } catch {
        showToast("No se pudo cerrar sesión")
    }
})

// ---------- Cards ----------

function getSelectedCard() {
    return cards.find((c) => c.id === selectedCardId)
}

// Card sin días activos = lista simple, sin separar por día
function hasNoDays() {
    const card = getSelectedCard()
    return !!card && activeDaysOf(card).length === 0
}

// Si el día seleccionado está desactivado en la card, salta al próximo día activo
function ensureValidDay() {
    const card = getSelectedCard()
    if (!card) return
    const days = activeDaysOf(card)
    if (days.length === 0 || days.includes(selectedDay)) return
    const start = WEEK_ORDER.indexOf(selectedDay)
    for (let i = 1; i <= 7; i++) {
        const day = WEEK_ORDER[(start + i) % 7]
        if (days.includes(day)) {
            selectedDay = day
            return
        }
    }
}

function renderDayTabs() {
    const card = getSelectedCard()
    const noDays = !!card && activeDaysOf(card).length === 0
    const today = new Date().getDay()
    dayTabsContainer.classList.toggle("hidden", noDays)

    dayTabButtons.forEach((btn) => {
        const day = Number(btn.dataset.day)
        const active = day === selectedDay
        btn.classList.toggle("hidden", card ? !activeDaysOf(card).includes(day) : false)
        btn.classList.toggle("active", active)
        btn.classList.toggle("today", day === today)
        btn.setAttribute("aria-pressed", String(active))
        btn.textContent = DAY_SHORT[day]

        const pending = tasks.filter(
            (t) => t.cardId === selectedCardId && (t.dayOfWeek ?? today) === day && !t.completed
        ).length
        if (pending > 0) {
            const count = document.createElement("span")
            count.className = "tab-count"
            count.textContent = pending
            count.setAttribute("aria-hidden", "true")
            btn.appendChild(count)
        }
    })
}

function renderCards() {
    const fragment = document.createDocumentFragment()
    cards.forEach((card) => {
        const chip = document.createElement("button")
        chip.type = "button"
        chip.className = "card-chip"
        chip.dataset.id = card.id
        chip.textContent = card.name
        const active = card.id === selectedCardId
        chip.classList.toggle("active", active)
        chip.setAttribute("aria-pressed", String(active))
        fragment.appendChild(chip)
    })
    cardChips.replaceChildren(fragment)

    const selected = getSelectedCard()
    cardTitleText.textContent = selected ? selected.name : "To-Do List"
}

function refreshCardsUI() {
    ensureValidDay()
    renderCards()
    renderDayTabs()
    renderTasks()
}

async function loadCards() {
    try {
        cards = await getCards(currentUser.uid)
        if (cards.length === 0) {
            const general = {
                id: getUUID(),
                name: "General",
                userid: currentUser.uid,
                activeDays: [...WEEK_ORDER],
                createdAt: Date.now()
            }
            general.docId = await insertCard(general)
            cards = [general]
        }
        cards.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        if (!cards.some((c) => c.id === selectedCardId)) selectedCardId = cards[0].id
        ensureValidDay()
        renderCards()
        renderDayTabs()
        return true
    } catch (error) {
        showAppError("No se pudieron cargar tus listas.")
        return false
    }
}

dayTabsContainer.addEventListener("click", (e) => {
    const btn = e.target.closest(".day-tab")
    if (!btn) return
    selectedDay = Number(btn.dataset.day)
    renderDayTabs()
    renderTasks()
})

cardChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".card-chip")
    if (!chip) return
    selectedCardId = chip.dataset.id
    refreshCardsUI()
})

buttonNewCard.addEventListener("click", () => {
    editingCardId = null
    cardDialogTitle.textContent = "Nueva card"
    cardNameInput.value = ""
    cardDayChecks.forEach((c) => { c.checked = true })
    cardDeleteButton.classList.add("hidden")
    clearFormError(cardError)
    cardDialog.showModal()
    cardNameInput.focus()
})

buttonCardSettings.addEventListener("click", () => {
    const card = getSelectedCard()
    if (!card) return
    const days = activeDaysOf(card)
    editingCardId = card.id
    cardDialogTitle.textContent = "Configurar card"
    cardNameInput.value = card.name
    cardDayChecks.forEach((c) => { c.checked = days.includes(Number(c.value)) })
    cardDeleteButton.classList.toggle("hidden", cards.length <= 1)
    clearFormError(cardError)
    cardDialog.showModal()
    cardNameInput.focus()
})

closeCardDialog.addEventListener("click", () => cardDialog.close())

cardSaveButton.addEventListener("click", async () => {
    clearFormError(cardError)
    const name = cardNameInput.value.trim()
    const activeDays = [...cardDayChecks].filter((c) => c.checked).map((c) => Number(c.value))
    if (name === "") return showFormError(cardError, "Ingresá un nombre válido")

    cardSaveButton.disabled = true
    try {
        if (editingCardId) {
            const card = cards.find((c) => c.id === editingCardId)
            if (!card) throw new Error("Card no encontrada")
            await updateCard(card.docId, { name, activeDays })
            card.name = name
            card.activeDays = activeDays
        } else {
            const card = {
                id: getUUID(),
                name,
                userid: currentUser.uid,
                activeDays,
                createdAt: Date.now()
            }
            card.docId = await insertCard(card)
            cards.push(card)
            selectedCardId = card.id
        }
        refreshCardsUI()
        cardDialog.close()
    } catch (error) {
        console.error(error)
        showFormError(cardError, "No se pudo guardar la card")
    } finally {
        cardSaveButton.disabled = false
    }
})

cardDeleteButton.addEventListener("click", async () => {
    const card = cards.find((c) => c.id === editingCardId)
    if (!card) return
    if (!confirm(`¿Borrar "${card.name}" y todas sus tareas?`)) return

    cardDeleteButton.disabled = true
    try {
        await deleteCard(card, currentUser.uid)
        cards = cards.filter((c) => c.id !== card.id)
        tasks = tasks.filter((t) => t.cardId !== card.id)
        selectedCardId = cards[0]?.id ?? null
        refreshCardsUI()
        cardDialog.close()
    } catch (error) {
        console.error(error)
        showFormError(cardError, "No se pudo borrar la card")
    } finally {
        cardDeleteButton.disabled = false
    }
})

// ---------- Tareas ----------

async function loadTask() {
    tasks = []
    try {
        let items = await getItems(currentUser.uid)
        // Tareas de antes de las cards: se asignan a la primera card
        if (cards.length > 0 && items.some((t) => t.cardId === undefined)) {
            await assignOrphanTasks(currentUser.uid, cards[0].id)
            items = await getItems(currentUser.uid)
        }
        tasks = items
        renderTasks()
        return true
    } catch (error) {
        renderTasks()
        showAppError("No se pudieron cargar tus tareas.")
        return false
    }
}

function isVisibleTask(task) {
    return task.cardId === selectedCardId
        && (hasNoDays() || (task.dayOfWeek ?? new Date().getDay()) === selectedDay)
}

function getDayTasks() {
    const today = new Date().getDay()
    return tasks.filter(
        (t) => t.cardId === selectedCardId && (t.dayOfWeek ?? today) === selectedDay
    )
}

// Construye la tarea con nodos del DOM: el texto del usuario nunca se interpreta como HTML.
function createTaskElement(task) {
    const li = document.createElement("li")
    li.dataset.id = task.id
    li.classList.toggle("completed", !!task.completed)
    li.classList.toggle("has-link", !!task.link)

    const check = document.createElement("button")
    check.type = "button"
    check.className = "check-button"
    check.setAttribute("role", "checkbox")
    check.setAttribute("aria-checked", String(!!task.completed))
    check.setAttribute("aria-label", task.completed ? "Marcar como pendiente" : "Marcar como hecha")

    const text = document.createElement("button")
    text.type = "button"
    text.className = "task-text"
    text.textContent = task.text

    li.append(check, text)

    if (task.link) {
        const link = document.createElement("button")
        link.type = "button"
        link.className = "link-button"
        link.title = "Abrir link"
        link.setAttribute("aria-label", "Abrir link")
        li.appendChild(link)
    }

    const menu = document.createElement("button")
    menu.type = "button"
    menu.className = "menu-button"
    menu.title = "Opciones"
    menu.setAttribute("aria-label", "Opciones de la tarea")
    menu.setAttribute("aria-haspopup", "menu")
    menu.setAttribute("aria-expanded", "false")
    li.appendChild(menu)

    return li
}

function renderTasks() {
    closeTaskMenu()
    const fragment = document.createDocumentFragment()
    tasks.filter(isVisibleTask).forEach((task) => {
        fragment.appendChild(createTaskElement(task))
    })
    activityList.replaceChildren(fragment)

    updateNextDayButton()
    renderDayTabs()
    updateProgress()
}

async function addTask(text) {
    const value = text.trim()
    if (!selectedCardId) return false
    if (value === "") {
        showFormError(inputError, "Ingresá un texto válido")
        return false
    }
    if (busy) return false

    busy = true
    activityButton.disabled = true
    clearFormError(inputError)

    const todo = {
        id: getUUID(),
        text: value,
        completed: false,
        userid: currentUser.uid,
        cardId: selectedCardId,
        dayOfWeek: hasNoDays() ? null : selectedDay
    }
    tasks.push(todo)
    renderTasks()

    try {
        todo.docId = await insert(todo)
        return true
    } catch {
        tasks = tasks.filter((t) => t.id !== todo.id)
        renderTasks()
        showToast("No se pudo guardar la tarea")
        return false
    } finally {
        busy = false
        activityButton.disabled = false
    }
}

async function handleAddTask() {
    const ok = await addTask(activityInput.value)
    if (ok) {
        activityInput.value = ""
        activityInput.focus()
    }
}

activityButton.addEventListener("click", handleAddTask)

activityInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return
    e.preventDefault()
    handleAddTask()
})

async function toggleTask(task) {
    const next = !task.completed
    task.completed = next
    renderTasks()
    try {
        await updateTask(task.docId, { completed: next })
    } catch {
        task.completed = !next
        renderTasks()
        showToast("No se pudo guardar el cambio")
    }
}

async function removeTask(task) {
    const previous = tasks
    tasks = tasks.filter((t) => t.id !== task.id)
    renderTasks()
    try {
        await deleteItem(task.docId)
    } catch {
        tasks = previous
        renderTasks()
        showToast("No se pudo borrar la tarea")
    }
}

// ---------- Editar tarea ----------

function openEditDialog(task) {
    editableTask = task
    editableInput.value = task.text
    editableLinkInput.value = task.link ?? ""
    clearFormError(editError)
    activityDialog.showModal()
    editableInput.focus()
}

function openTaskLink(task) {
    const safeLink = normalizeLink(task.link ?? "")
    if (safeLink) window.open(safeLink, "_blank", "noopener,noreferrer")
}

async function saveEdit() {
    const task = editableTask
    if (!task) return
    const text = editableInput.value.trim()
    if (text === "") return showFormError(editError, "Ingresá un texto válido")

    const link = normalizeLink(editableLinkInput.value)
    if (link === null) return showFormError(editError, "Ingresá un link válido")
    if (text === task.text && link === (task.link ?? "")) {
        return showFormError(editError, "No hay cambios para guardar")
    }

    editableButton.disabled = true
    try {
        await updateTask(task.docId, { text, link })
        task.text = text
        task.link = link
        renderTasks()
        activityDialog.close()
    } catch (error) {
        console.error(error)
        showFormError(editError, "No se pudo guardar")
    } finally {
        editableButton.disabled = false
    }
}

editableInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) saveEdit()
})

editableLinkInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) saveEdit()
})

editableButton.addEventListener("click", saveEdit)

closingModalButton.addEventListener("click", () => activityDialog.close())

// ---------- Mover tareas ----------

function fillMoveDays(cardId, preferredDay) {
    const card = cards.find((c) => c.id === cardId)
    if (!card) return
    const days = WEEK_ORDER.filter((d) => activeDaysOf(card).includes(d))
    const noDays = days.length === 0

    moveDayField.classList.toggle("hidden", noDays)
    moveDaySelect.replaceChildren()

    days.forEach((d) => {
        const option = document.createElement("option")
        option.value = d
        option.textContent = DAY_LONG[d]
        moveDaySelect.appendChild(option)
    })
    if (!noDays) moveDaySelect.value = days.includes(preferredDay) ? preferredDay : days[0]
}

function openMoveDialog(task) {
    movingTaskId = task.id
    moveCardSelect.replaceChildren()
    cards.forEach((card) => {
        const option = document.createElement("option")
        option.value = card.id
        option.textContent = card.name
        moveCardSelect.appendChild(option)
    })
    moveCardSelect.value = task.cardId
    moveCardField.classList.toggle("hidden", cards.length <= 1)
    fillMoveDays(task.cardId, task.dayOfWeek ?? new Date().getDay())
    moveDialog.showModal()
}

moveCardSelect.addEventListener("change", () => fillMoveDays(moveCardSelect.value, selectedDay))

closeMoveDialog.addEventListener("click", () => moveDialog.close())

moveSaveButton.addEventListener("click", async () => {
    const task = tasks.find((t) => t.id === movingTaskId)
    const targetCard = cards.find((c) => c.id === moveCardSelect.value)
    moveDialog.close()
    if (!task || !targetCard) return

    const newDay = activeDaysOf(targetCard).length === 0 ? null : Number(moveDaySelect.value)
    if (task.cardId === targetCard.id && (task.dayOfWeek ?? null) === newDay) return

    const previousCard = task.cardId
    const previousDay = task.dayOfWeek
    task.cardId = targetCard.id
    task.dayOfWeek = newDay
    renderTasks()

    try {
        await updateItems([task.docId], { cardId: task.cardId, dayOfWeek: task.dayOfWeek })
    } catch {
        task.cardId = previousCard
        task.dayOfWeek = previousDay
        renderTasks()
        showToast("No se pudo mover la tarea")
    }
})

// ---------- Pasar todas al próximo día ----------

function getNextDay(card, day) {
    const days = activeDaysOf(card)
    if (days.length === 0) return null
    const start = WEEK_ORDER.indexOf(day)
    for (let i = 1; i < 7; i++) {
        const candidate = WEEK_ORDER[(start + i) % 7]
        if (days.includes(candidate)) return candidate
    }
    return null
}

function updateNextDayButton() {
    const next = getNextDay(getSelectedCard(), selectedDay)
    const show = next !== null && getDayTasks().length > 0
    nextDayButton.classList.toggle("hidden", !show)
    if (show) nextDayButton.textContent = `Pasar todas al próximo día (${DAY_SHORT[next]})`
}

nextDayButton.addEventListener("click", async () => {
    const next = getNextDay(getSelectedCard(), selectedDay)
    const moving = getDayTasks()
    if (next === null || moving.length === 0) return

    const previousDays = moving.map((t) => [t, t.dayOfWeek])
    moving.forEach((t) => { t.dayOfWeek = next })
    renderTasks()

    try {
        await updateItems(moving.map((t) => t.docId), { dayOfWeek: next })
    } catch {
        previousDays.forEach(([task, day]) => { task.dayOfWeek = day })
        renderTasks()
        showToast("No se pudieron mover las tareas")
    }
})

// ---------- Menú de tarea ----------

function closeTaskMenu(restoreFocus = false) {
    const button = menuButton
    taskMenu.classList.add("hidden")
    menuTask = null
    menuButton = null
    if (restoreFocus) button?.focus()
}

function openTaskMenu(button, task) {
    if (menuTask && menuTask.id === task.id) {
        closeTaskMenu(true)
        return
    }

    closeTaskMenu()
    menuTask = task
    menuButton = button
    taskMenu.classList.remove("hidden")

    const rect = button.getBoundingClientRect()
    const width = taskMenu.offsetWidth
    const height = taskMenu.offsetHeight
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top = rect.bottom + 4 + height > window.innerHeight - 8
        ? rect.top - height - 4
        : rect.bottom + 4
    taskMenu.style.left = `${left}px`
    taskMenu.style.top = `${top}px`

    button.setAttribute("aria-expanded", "true")
    taskMenu.querySelector("button")?.focus()
}

activityList.addEventListener("click", (e) => {
    const li = e.target.closest("li")
    if (!li) return
    const task = tasks.find((t) => t.id === li.dataset.id)
    if (!task) return

    if (e.target.closest(".check-button")) {
        toggleTask(task)
        return
    }
    if (e.target.closest(".menu-button")) {
        openTaskMenu(e.target.closest(".menu-button"), task)
        return
    }
    if (e.target.closest(".link-button")) {
        openTaskLink(task)
        return
    }
    openEditDialog(task)
})

taskMenu.addEventListener("click", (e) => {
    const action = e.target.closest("button")?.dataset.action
    const task = menuTask
    closeTaskMenu()
    if (!task || !action) return

    if (action === "edit") {
        openEditDialog(task)
    } else if (action === "move") {
        openMoveDialog(task)
    } else if (action === "delete") {
        removeTask(task)
    }
})

// Navegación por teclado dentro del menú (patrón ARIA de menú).
taskMenu.addEventListener("keydown", (e) => {
    const items = [...taskMenu.querySelectorAll("button")]
    const index = items.indexOf(document.activeElement)
    if (index === -1) return

    if (e.key === "ArrowDown") {
        e.preventDefault()
        items[(index + 1) % items.length].focus()
    } else if (e.key === "ArrowUp") {
        e.preventDefault()
        items[(index - 1 + items.length) % items.length].focus()
    } else if (e.key === "Home") {
        e.preventDefault()
        items[0].focus()
    } else if (e.key === "End") {
        e.preventDefault()
        items[items.length - 1].focus()
    }
})

// Si el foco sale del menú (Tab o click afuera), se cierra.
taskMenu.addEventListener("focusout", (e) => {
    if (!taskMenu.contains(e.relatedTarget)) closeTaskMenu()
})

document.addEventListener("click", (e) => {
    if (!e.target.closest("#task-menu") && !e.target.closest(".menu-button")) closeTaskMenu()
})

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menuTask) closeTaskMenu(true)
})

window.addEventListener("resize", () => closeTaskMenu())
window.addEventListener("scroll", () => closeTaskMenu(), true)

// ---------- Progreso ----------

function updateProgress() {
    const visible = tasks.filter(isVisibleTask)
    dayProgress.classList.toggle("hidden", visible.length === 0)

    if (visible.length === 0) {
        progressFill.style.width = "0%"
        progressBar.setAttribute("aria-valuenow", "0")
        progressBar.setAttribute("aria-valuetext", "")
        progressText.textContent = ""
        return
    }

    const done = visible.filter((t) => t.completed).length
    const percent = Math.round((done / visible.length) * 100)
    progressText.textContent = `${done} de ${visible.length} ${visible.length === 1 ? "hecha" : "hechas"}`
    progressFill.style.width = `${percent}%`
    progressBar.setAttribute("aria-valuenow", String(percent))
    progressBar.setAttribute("aria-valuetext", `${done} de ${visible.length} hechas`)
}
