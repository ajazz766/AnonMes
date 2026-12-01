const searchInput = document.getElementById("search-input");
const chatList = document.getElementById("chat-list");
const chatUserName = document.getElementById("chat-user-name");
const chatAvatar = document.getElementById("chat-avatar") || document.querySelector(".chat-header .avatar");
const messagesContainer = document.getElementById("messages-container");
const searchErrorEl = document.getElementById("search-error");
const profileBtn = document.getElementById("profile-btn") || document.querySelector(".profile-btn");

const emptyState = document.getElementById("empty-state");
const chatWindow = document.getElementById("chat-window");

const messageForm = document.getElementById("message-form") || document.querySelector(".chat-input-form");
const messageInput =
    document.getElementById("message-input") ||
    document.getElementById("chat-input") ||
    document.querySelector(".message-input, .chat-input, textarea, input[type='text']:not(#search-input)");
const sendBtn = document.getElementById("send-btn") || document.querySelector(".send-btn");

const MAX_MESSAGE_LENGTH = 2000;

let currentUser = null;
let currentUsername = null;
let activeUsername = null;
let searchNoticeTimer = null;
let profileModalBackdrop = null;
let chatRequestModalBackdrop = null;
let declinedModalBackdrop = null;
let ws = null;
let wsReconnectTimer = null;

const messagesByUser = {};
const pendingRequestsByUser = {};
const declinedByUsers = new Set();

function getInitialLetter(value) {
    const clean = (value || "").trim();
    return clean ? clean.slice(0, 1).toUpperCase() : "?";
}

function formatNowTime() {
    const now = new Date();
    return now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function syncChatViewport() {
    const hasActiveChat = Boolean(activeUsername);
    if (emptyState) {
        emptyState.classList.toggle("hidden", hasActiveChat);
    }
    if (chatWindow) {
        chatWindow.classList.toggle("hidden", !hasActiveChat);
    }
}

function showSearchNotice(message) {
    if (!searchInput) return;

    let noticeEl = searchErrorEl;
    if (!noticeEl) {
        noticeEl = document.getElementById("search-notice");
        if (!noticeEl) {
            noticeEl = document.createElement("div");
            noticeEl.id = "search-notice";
            noticeEl.className = "search-notice";
            noticeEl.style.color = "#ef4444";
            noticeEl.style.fontSize = "12px";
            noticeEl.style.marginTop = "6px";
            searchInput.insertAdjacentElement("afterend", noticeEl);
        }
    }

    noticeEl.textContent = message;
    noticeEl.style.display = "block";

    if (searchNoticeTimer) {
        clearTimeout(searchNoticeTimer);
    }
    searchNoticeTimer = setTimeout(() => {
        noticeEl.textContent = "";
        noticeEl.style.display = "none";
    }, 3000);
}

function clearSearchNotice() {
    const noticeEl = searchErrorEl || document.getElementById("search-notice");
    if (noticeEl) {
        noticeEl.textContent = "";
        noticeEl.style.display = "none";
    }
    if (searchNoticeTimer) {
        clearTimeout(searchNoticeTimer);
        searchNoticeTimer = null;
    }
}

function formatApiError(data, fallback = "Произошла ошибка") {
    if (!data) return fallback;
    if (Array.isArray(data.detail)) {
        return data.detail[0]?.msg || fallback;
    }
    return data.detail || fallback;
}

function updateChatPreview(username, text) {
    if (!chatList || !username) return;
    const item = chatList.querySelector(`[data-username="${CSS.escape(username)}"]`);
    if (!item) return;

    const previewEl = item.querySelector(".chat-item-preview");
    if (previewEl) {
        previewEl.textContent = text;
    }
}

function appendMessageToState(peerUsername, messageObj) {
    if (!peerUsername) return;

    if (!messagesByUser[peerUsername]) {
        messagesByUser[peerUsername] = [];
    }
    messagesByUser[peerUsername].push(messageObj);
    updateChatPreview(peerUsername, messageObj.text);

    if (activeUsername === peerUsername) {
        renderMessages(activeUsername);
    }
}

function closeDeclinedModal() {
    if (declinedModalBackdrop) {
        declinedModalBackdrop.remove();
        declinedModalBackdrop = null;
    }
}

function openDeclinedNoticeModal(targetUsername) {
    closeDeclinedModal();

    const cleanTarget = (targetUsername || "").trim();

    const backdrop = document.createElement("div");
    backdrop.className = "declined-modal-backdrop";
    backdrop.style.position = "fixed";
    backdrop.style.inset = "0";
    backdrop.style.zIndex = "130";
    backdrop.style.display = "flex";
    backdrop.style.alignItems = "center";
    backdrop.style.justifyContent = "center";
    backdrop.style.background = "rgba(0, 0, 0, 0.7)";
    backdrop.style.padding = "16px";

    const modal = document.createElement("div");
    modal.className = "declined-modal";
    modal.style.width = "100%";
    modal.style.maxWidth = "340px";
    modal.style.padding = "20px";
    modal.style.borderRadius = "14px";
    modal.style.background = "#141820";
    modal.style.border = "1px solid rgba(255, 255, 255, 0.14)";
    modal.style.boxShadow = "0 18px 44px rgba(0, 0, 0, 0.65)";
    modal.style.color = "#f3f4f6";
    modal.style.display = "flex";
    modal.style.flexDirection = "column";
    modal.style.gap = "12px";

    const titleEl = document.createElement("div");
    titleEl.style.fontSize = "17px";
    titleEl.style.fontWeight = "600";
    titleEl.style.lineHeight = "1.35";
    titleEl.textContent = cleanTarget
        ? `@${cleanTarget} отклонил запрос на общение`
        : "Запрос на общение отклонён";

    const descEl = document.createElement("div");
    descEl.style.fontSize = "13px";
    descEl.style.color = "#9ca3af";
    descEl.style.lineHeight = "1.4";
    descEl.textContent = "Пользователь не принял приглашение к переписке.";

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.textContent = "Понятно";
    okBtn.style.marginTop = "4px";
    okBtn.style.width = "100%";
    okBtn.style.padding = "10px 12px";
    okBtn.style.borderRadius = "8px";
    okBtn.style.border = "none";
    okBtn.style.background = "#2563eb";
    okBtn.style.color = "#ffffff";
    okBtn.style.fontWeight = "600";
    okBtn.style.cursor = "pointer";
    okBtn.addEventListener("click", closeDeclinedModal);

    modal.append(titleEl, descEl, okBtn);
    backdrop.append(modal);

    backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) {
            closeDeclinedModal();
        }
    });

    document.body.append(backdrop);
    declinedModalBackdrop = backdrop;
}

function closeChatRequestModal() {
    if (chatRequestModalBackdrop) {
        chatRequestModalBackdrop.remove();
        chatRequestModalBackdrop = null;
    }
}

function openNextChatRequestModal() {
    if (chatRequestModalBackdrop) return;

    const senders = Object.keys(pendingRequestsByUser);
    if (!senders.length) return;

    const senderUsername = senders[0];
    const reqQueue = pendingRequestsByUser[senderUsername] || [];
    const latest = reqQueue[reqQueue.length - 1];
    if (!latest) {
        delete pendingRequestsByUser[senderUsername];
        openNextChatRequestModal();
        return;
    }

    const backdrop = document.createElement("div");
    backdrop.className = "chat-request-modal-backdrop";
    backdrop.style.position = "fixed";
    backdrop.style.inset = "0";
    backdrop.style.zIndex = "120";
    backdrop.style.display = "flex";
    backdrop.style.alignItems = "center";
    backdrop.style.justifyContent = "center";
    backdrop.style.background = "rgba(0, 0, 0, 0.7)";
    backdrop.style.padding = "16px";

    const modal = document.createElement("div");
    modal.className = "chat-request-modal";
    modal.style.width = "100%";
    modal.style.maxWidth = "360px";
    modal.style.padding = "20px";
    modal.style.borderRadius = "14px";
    modal.style.background = "#141820";
    modal.style.border = "1px solid rgba(255, 255, 255, 0.14)";
    modal.style.boxShadow = "0 18px 44px rgba(0, 0, 0, 0.65)";
    modal.style.color = "#f3f4f6";
    modal.style.display = "flex";
    modal.style.flexDirection = "column";
    modal.style.gap = "14px";

    const titleEl = document.createElement("div");
    titleEl.style.fontSize = "17px";
    titleEl.style.fontWeight = "600";
    titleEl.style.lineHeight = "1.35";
    titleEl.textContent = `${latest.fromName} (@${senderUsername}) хочет с вами общаться`;

    const previewBox = document.createElement("div");
    previewBox.style.padding = "10px 12px";
    previewBox.style.borderRadius = "10px";
    previewBox.style.background = "#0d1017";
    previewBox.style.border = "1px solid rgba(255, 255, 255, 0.08)";
    previewBox.style.fontSize = "13px";
    previewBox.style.color = "#d1d5db";
    previewBox.style.wordBreak = "break-word";
    previewBox.textContent = latest.text;

    const actionsRow = document.createElement("div");
    actionsRow.style.display = "flex";
    actionsRow.style.gap = "10px";
    actionsRow.style.marginTop = "2px";

    const acceptBtn = document.createElement("button");
    acceptBtn.type = "button";
    acceptBtn.textContent = "Принять";
    acceptBtn.style.flex = "1";
    acceptBtn.style.padding = "10px 12px";
    acceptBtn.style.borderRadius = "8px";
    acceptBtn.style.border = "none";
    acceptBtn.style.background = "#16a34a";
    acceptBtn.style.color = "#ffffff";
    acceptBtn.style.fontWeight = "600";
    acceptBtn.style.cursor = "pointer";

    const declineBtn = document.createElement("button");
    declineBtn.type = "button";
    declineBtn.textContent = "Отклонить";
    declineBtn.style.flex = "1";
    declineBtn.style.padding = "10px 12px";
    declineBtn.style.borderRadius = "8px";
    declineBtn.style.border = "1px solid rgba(239, 68, 68, 0.45)";
    declineBtn.style.background = "rgba(239, 68, 68, 0.16)";
    declineBtn.style.color = "#fca5a5";
    declineBtn.style.fontWeight = "600";
    declineBtn.style.cursor = "pointer";

    acceptBtn.addEventListener("click", () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ action: "allow_user", username: senderUsername }));
        }

        addUserToList({ username: senderUsername, name: latest.fromName }, { activate: true });

        for (const item of pendingRequestsByUser[senderUsername] || []) {
            appendMessageToState(senderUsername, {
                type: "incoming",
                text: item.text,
                time: item.time,
            });
        }

        delete pendingRequestsByUser[senderUsername];
        closeChatRequestModal();
        openNextChatRequestModal();
    });

    declineBtn.addEventListener("click", () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ action: "block_user", username: senderUsername }));
        }

        delete pendingRequestsByUser[senderUsername];
        closeChatRequestModal();
        openNextChatRequestModal();
    });

    actionsRow.append(acceptBtn, declineBtn);
    modal.append(titleEl, previewBox, actionsRow);
    backdrop.append(modal);

    document.body.append(backdrop);
    chatRequestModalBackdrop = backdrop;
}

function connectWebSocket() {
    if (!currentUsername) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
    }

    if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        console.log("[WS] Подключено как", currentUsername);
    };

    ws.onmessage = (event) => {
        let data;
        try {
            data = JSON.parse(event.data);
        } catch {
            return;
        }

        if (data.type === "message" && typeof data.from === "string" && typeof data.text === "string") {
            if (!chatList.querySelector(`[data-username="${CSS.escape(data.from)}"]`)) {
                return;
            }

            appendMessageToState(data.from, {
                type: "incoming",
                text: data.text,
                time: formatNowTime(),
            });
        } else if (data.type === "message_request" && typeof data.from === "string" && typeof data.text === "string") {
            if (!pendingRequestsByUser[data.from]) {
                pendingRequestsByUser[data.from] = [];
            }
            pendingRequestsByUser[data.from].push({
                fromName: data.from_name || data.from,
                text: data.text,
                time: formatNowTime(),
            });
            openNextChatRequestModal();
        } else if (data.type === "status") {
            if (data.status === "offline") {
                console.log(`[WS] Пользователь ${data.to} сейчас оффлайн`);
            } else if (data.status === "blocked") {
                if (typeof data.to === "string" && data.to.trim()) {
                    declinedByUsers.add(data.to.trim());
                }
                openDeclinedNoticeModal(data.to);
            }
        } else if (data.type === "error") {
            console.warn("[WS] Ошибка сервера:", data.detail);
        }
    };

    ws.onclose = (event) => {
        console.log("[WS] Соединение закрыто:", event.code);
        ws = null;
        if (event.code !== 1008 && event.code !== 4001 && currentUsername) {
            wsReconnectTimer = setTimeout(connectWebSocket, 2000);
        }
    };

    ws.onerror = (err) => {
        console.error("[WS] Ошибка сокета:", err);
    };
}

function sendChatMessage(rawText) {
    const text = (rawText || "").trim();
    if (!text) return false;

    if (text.length > MAX_MESSAGE_LENGTH) {
        console.warn(`[WS] Превышен лимит ${MAX_MESSAGE_LENGTH} символов`);
        return false;
    }

    if (!activeUsername) {
        console.warn("[WS] Сначала выбери собеседника");
        return false;
    }

    if (declinedByUsers.has(activeUsername)) {
        openDeclinedNoticeModal(activeUsername);
        return false;
    }

    if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.warn("[WS] WebSocket ещё не подключён");
        connectWebSocket();
        return false;
    }

    ws.send(JSON.stringify({
        to: activeUsername,
        text,
    }));

    appendMessageToState(activeUsername, {
        type: "outgoing",
        text,
        time: formatNowTime(),
    });

    return true;
}

async function loadCurrentUser() {
    try {
        const res = await fetch("/me");
        if (res.ok) {
            const me = await res.json();
            currentUser = me;
            currentUsername = me.username;
            connectWebSocket();
        }
    } catch (err) {
        console.error("Не удалось получить текущего юзера:", err);
    }
}

function closeProfileModal() {
    if (profileModalBackdrop) {
        profileModalBackdrop.remove();
        profileModalBackdrop = null;
    }
}

function openProfileModal() {
    if (profileModalBackdrop) {
        closeProfileModal();
        return;
    }

    const backdrop = document.createElement("div");
    backdrop.className = "profile-modal-backdrop";
    backdrop.style.position = "fixed";
    backdrop.style.inset = "0";
    backdrop.style.zIndex = "100";
    backdrop.style.display = "flex";
    backdrop.style.alignItems = "center";
    backdrop.style.justifyContent = "center";
    backdrop.style.background = "rgba(0, 0, 0, 0.65)";

    const modal = document.createElement("div");
    modal.className = "profile-modal";
    modal.style.width = "100%";
    modal.style.maxWidth = "320px";
    modal.style.padding = "18px";
    modal.style.borderRadius = "14px";
    modal.style.background = "#141820";
    modal.style.border = "1px solid rgba(255, 255, 255, 0.12)";
    modal.style.boxShadow = "0 16px 40px rgba(0, 0, 0, 0.6)";
    modal.style.color = "#f3f4f6";
    modal.style.display = "flex";
    modal.style.flexDirection = "column";
    modal.style.gap = "12px";

    const topRow = document.createElement("div");
    topRow.style.display = "flex";
    topRow.style.alignItems = "center";
    topRow.style.justifyContent = "space-between";

    const headerLabel = document.createElement("div");
    headerLabel.style.fontSize = "12px";
    headerLabel.style.textTransform = "uppercase";
    headerLabel.style.letterSpacing = "0.06em";
    headerLabel.style.opacity = "0.65";
    headerLabel.textContent = "Настройки профиля";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "✕";
    closeBtn.style.background = "transparent";
    closeBtn.style.border = "none";
    closeBtn.style.color = "#9ca3af";
    closeBtn.style.cursor = "pointer";
    closeBtn.style.fontSize = "14px";
    closeBtn.addEventListener("click", closeProfileModal);

    topRow.append(headerLabel, closeBtn);

    const nameRow = document.createElement("div");
    nameRow.style.display = "flex";
    nameRow.style.alignItems = "center";
    nameRow.style.gap = "8px";

    const nameText = document.createElement("span");
    nameText.style.fontSize = "17px";
    nameText.style.fontWeight = "600";
    nameText.textContent = currentUser?.name || "Без имени";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.title = "Изменить имя";
    editBtn.textContent = "✎";
    editBtn.style.background = "rgba(255, 255, 255, 0.07)";
    editBtn.style.border = "1px solid rgba(255, 255, 255, 0.12)";
    editBtn.style.borderRadius = "6px";
    editBtn.style.color = "#e5e7eb";
    editBtn.style.cursor = "pointer";
    editBtn.style.padding = "2px 7px";
    editBtn.style.fontSize = "13px";

    nameRow.append(nameText, editBtn);

    const editBox = document.createElement("div");
    editBox.style.display = "none";
    editBox.style.gap = "6px";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 50;
    nameInput.value = currentUser?.name || "";
    nameInput.style.flex = "1";
    nameInput.style.padding = "7px 10px";
    nameInput.style.borderRadius = "8px";
    nameInput.style.border = "1px solid rgba(255, 255, 255, 0.16)";
    nameInput.style.background = "#0d1017";
    nameInput.style.color = "#f9fafb";

    const saveNameBtn = document.createElement("button");
    saveNameBtn.type = "button";
    saveNameBtn.textContent = "Ок";
    saveNameBtn.style.padding = "7px 12px";
    saveNameBtn.style.borderRadius = "8px";
    saveNameBtn.style.border = "none";
    saveNameBtn.style.background = "#2563eb";
    saveNameBtn.style.color = "#fff";
    saveNameBtn.style.cursor = "pointer";

    editBox.append(nameInput, saveNameBtn);

    const statusMsg = document.createElement("div");
    statusMsg.style.fontSize = "12px";
    statusMsg.style.minHeight = "16px";
    statusMsg.style.color = "#f87171";

    editBtn.addEventListener("click", () => {
        const isHidden = editBox.style.display === "none";
        editBox.style.display = isHidden ? "flex" : "none";
        statusMsg.textContent = "";
        if (isHidden) {
            nameInput.value = currentUser?.name || nameText.textContent;
            nameInput.focus();
        }
    });

    async function submitNameChange() {
        const trimmed = nameInput.value.trim();
        if (!trimmed) {
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Введи имя";
            return;
        }

        try {
            const res = await fetch("/api/profile", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ new_name: trimmed }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                statusMsg.style.color = "#f87171";
                statusMsg.textContent = formatApiError(data, "Не удалось обновить имя");
                return;
            }

            currentUser = { ...currentUser, name: data.name || trimmed };
            nameText.textContent = currentUser.name;
            editBox.style.display = "none";
            statusMsg.style.color = "#4ade80";
            statusMsg.textContent = "Имя обновлено";
        } catch (err) {
            console.error(err);
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Ошибка сети";
        }
    }

    saveNameBtn.addEventListener("click", submitNameChange);
    nameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            submitNameChange();
        }
    });

    const handleEl = document.createElement("div");
    handleEl.style.fontSize = "13px";
    handleEl.style.opacity = "0.7";
    handleEl.textContent = currentUser?.username ? `@${currentUser.username}` : "";

    const passwordBox = document.createElement("div");
    passwordBox.style.display = "none";
    passwordBox.style.flexDirection = "column";
    passwordBox.style.gap = "7px";
    passwordBox.style.padding = "10px";
    passwordBox.style.borderRadius = "10px";
    passwordBox.style.background = "#0d1017";
    passwordBox.style.border = "1px solid rgba(255, 255, 255, 0.1)";

    const oldPassInput = document.createElement("input");
    oldPassInput.type = "password";
    oldPassInput.placeholder = "Старый пароль";
    oldPassInput.autocomplete = "current-password";
    oldPassInput.style.width = "100%";
    oldPassInput.style.boxSizing = "border-box";
    oldPassInput.style.padding = "7px 10px";
    oldPassInput.style.borderRadius = "8px";
    oldPassInput.style.border = "1px solid rgba(255, 255, 255, 0.16)";
    oldPassInput.style.background = "#141820";
    oldPassInput.style.color = "#f9fafb";

    const newPassInput = document.createElement("input");
    newPassInput.type = "password";
    newPassInput.placeholder = "Новый пароль";
    newPassInput.autocomplete = "new-password";
    newPassInput.style.width = "100%";
    newPassInput.style.boxSizing = "border-box";
    newPassInput.style.padding = "7px 10px";
    newPassInput.style.borderRadius = "8px";
    newPassInput.style.border = "1px solid rgba(255, 255, 255, 0.16)";
    newPassInput.style.background = "#141820";
    newPassInput.style.color = "#f9fafb";

    const confirmPassBtn = document.createElement("button");
    confirmPassBtn.type = "button";
    confirmPassBtn.textContent = "Сохранить пароль";
    confirmPassBtn.style.width = "100%";
    confirmPassBtn.style.padding = "8px 10px";
    confirmPassBtn.style.borderRadius = "8px";
    confirmPassBtn.style.border = "none";
    confirmPassBtn.style.background = "#2563eb";
    confirmPassBtn.style.color = "#fff";
    confirmPassBtn.style.cursor = "pointer";

    async function submitPasswordChange() {
        const oldPass = oldPassInput.value.trim();
        const newPass = newPassInput.value.trim();

        if (!oldPass || !newPass) {
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Заполни старый и новый пароль";
            return;
        }

        if (oldPass === newPass) {
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Новый пароль должен отличаться от старого";
            return;
        }

        confirmPassBtn.disabled = true;
        try {
            const res = await fetch("/api/password", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    old_pass: oldPass,
                    new_pass: newPass,
                }),
            });
            const data = await res.json().catch(() => ({}));

            if (!res.ok) {
                statusMsg.style.color = "#f87171";
                statusMsg.textContent = formatApiError(data, "Не удалось сменить пароль");
                return;
            }

            oldPassInput.value = "";
            newPassInput.value = "";
            passwordBox.style.display = "none";
            statusMsg.style.color = "#4ade80";
            statusMsg.textContent = data.message || "Пароль успешно изменён";
        } catch (err) {
            console.error(err);
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Ошибка сети при смене пароля";
        } finally {
            confirmPassBtn.disabled = false;
        }
    }

    confirmPassBtn.addEventListener("click", submitPasswordChange);
    newPassInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            submitPasswordChange();
        }
    });

    passwordBox.append(oldPassInput, newPassInput, confirmPassBtn);

    const actionsBox = document.createElement("div");
    actionsBox.style.display = "flex";
    actionsBox.style.flexDirection = "column";
    actionsBox.style.gap = "8px";
    actionsBox.style.marginTop = "4px";

    const changePassBtn = document.createElement("button");
    changePassBtn.type = "button";
    changePassBtn.textContent = "Сменить пароль";
    changePassBtn.style.width = "100%";
    changePassBtn.style.padding = "9px 10px";
    changePassBtn.style.borderRadius = "8px";
    changePassBtn.style.border = "1px solid rgba(255, 255, 255, 0.14)";
    changePassBtn.style.background = "#1f2533";
    changePassBtn.style.color = "#f9fafb";
    changePassBtn.style.cursor = "pointer";
    changePassBtn.addEventListener("click", () => {
        const isHidden = passwordBox.style.display === "none";
        passwordBox.style.display = isHidden ? "flex" : "none";
        statusMsg.textContent = "";
        if (isHidden) {
            oldPassInput.focus();
        }
    });

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.textContent = "Выйти";
    logoutBtn.style.width = "100%";
    logoutBtn.style.padding = "9px 10px";
    logoutBtn.style.borderRadius = "8px";
    logoutBtn.style.border = "1px solid rgba(255, 255, 255, 0.14)";
    logoutBtn.style.background = "#1f2533";
    logoutBtn.style.color = "#f9fafb";
    logoutBtn.style.cursor = "pointer";
    logoutBtn.addEventListener("click", async () => {
        currentUsername = null;
        await fetch("/logout", { method: "POST" }).catch(() => {});
        window.location.href = "/login";
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.textContent = "Удалить аккаунт";
    deleteBtn.style.width = "100%";
    deleteBtn.style.padding = "9px 10px";
    deleteBtn.style.borderRadius = "8px";
    deleteBtn.style.border = "1px solid rgba(239, 68, 68, 0.4)";
    deleteBtn.style.background = "rgba(239, 68, 68, 0.14)";
    deleteBtn.style.color = "#fca5a5";
    deleteBtn.style.cursor = "pointer";
    deleteBtn.addEventListener("click", async () => {
        if (!window.confirm("Точно удалить аккаунт? Восстановить не получится.")) {
            return;
        }
        try {
            const res = await fetch("/me", { method: "DELETE" });
            if (res.ok) {
                currentUsername = null;
                window.location.href = "/register";
            } else {
                const data = await res.json().catch(() => ({}));
                statusMsg.style.color = "#f87171";
                statusMsg.textContent = formatApiError(data, "Не удалось удалить аккаунт");
            }
        } catch (err) {
            console.error(err);
            statusMsg.style.color = "#f87171";
            statusMsg.textContent = "Ошибка сети при удалении";
        }
    });

    actionsBox.append(changePassBtn, logoutBtn, deleteBtn);
    modal.append(topRow, nameRow, editBox, handleEl, passwordBox, statusMsg, actionsBox);
    backdrop.append(modal);

    backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) {
            closeProfileModal();
        }
    });

    document.body.append(backdrop);
    profileModalBackdrop = backdrop;
}

if (profileBtn) {
    profileBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openProfileModal();
    });
}

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        closeProfileModal();
        closeDeclinedModal();
    }
});

function renderMessages(username) {
    if (!messagesContainer) return;
    messagesContainer.innerHTML = "";

    if (!username) return;

    const history = messagesByUser[username] || [];
    for (const msg of history) {
        const msgEl = document.createElement("div");
        msgEl.className = `message ${msg.type || "outgoing"}`;

        const bubbleEl = document.createElement("div");
        bubbleEl.className = "message-bubble";
        bubbleEl.textContent = msg.text;

        const timeEl = document.createElement("span");
        timeEl.className = "message-time";
        timeEl.textContent = msg.time || "";

        msgEl.append(bubbleEl, timeEl);
        messagesContainer.append(msgEl);
    }

    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function setActiveChat(item) {
    if (!item) return;

    document.querySelectorAll(".chat-item").forEach((el) => el.classList.remove("active"));
    item.classList.add("active");

    activeUsername = item.dataset.username || null;
    syncChatViewport();

    const name = item.dataset.name || item.dataset.username;
    if (chatUserName) {
        chatUserName.textContent = name;
    }

    if (chatAvatar) {
        chatAvatar.textContent = getInitialLetter(item.dataset.username || name);
    }

    renderMessages(activeUsername);
}

function syncInitialAvatars() {
    document.querySelectorAll(".chat-item").forEach((item) => {
        const avatar = item.querySelector(".avatar");
        if (avatar) {
            avatar.textContent = getInitialLetter(item.dataset.username || item.dataset.name);
        }
    });
}

function addUserToList(user, { activate = true } = {}) {
    if (currentUsername && user.username === currentUsername) {
        showSearchNotice("Нельзя добавить самого себя");
        return;
    }

    const existing = chatList.querySelector(`[data-username="${CSS.escape(user.username)}"]`);
    if (existing) {
        if (activate) {
            setActiveChat(existing);
        }
        return;
    }

    const item = document.createElement("div");
    item.className = "chat-item";
    item.dataset.username = user.username;
    item.dataset.name = user.name;

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = getInitialLetter(user.username || user.name);

    const info = document.createElement("div");
    info.className = "chat-item-info";

    const nameEl = document.createElement("span");
    nameEl.className = "chat-item-name";
    nameEl.textContent = user.name;

    const previewEl = document.createElement("span");
    previewEl.className = "chat-item-preview";
    previewEl.textContent = `@${user.username}`;

    info.append(nameEl, previewEl);
    item.append(avatar, info);

    item.addEventListener("click", () => setActiveChat(item));

    chatList.prepend(item);
    if (activate) {
        setActiveChat(item);
    }
}

searchInput.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;

    const username = searchInput.value.trim();
    if (!username) return;

    if (currentUsername && username === currentUsername) {
        showSearchNotice("Нельзя добавить самого себя");
        return;
    }

    try {
        const res = await fetch("/searchUser", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
            showSearchNotice(formatApiError(data, "Пользователь не найден"));
            return;
        }

        clearSearchNotice();
        addUserToList(data, { activate: true });
        searchInput.value = "";
    } catch (err) {
        console.error("Ошибка запроса:", err);
        showSearchNotice("Ошибка сети при поиске");
    }
});

if (messageForm && messageInput) {
    messageForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (sendChatMessage(messageInput.value)) {
            messageInput.value = "";
            messageInput.focus();
        }
    });
}

if (messageInput) {
    messageInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !messageForm) {
            e.preventDefault();
            if (sendChatMessage(messageInput.value)) {
                messageInput.value = "";
            }
        }
    });
}

if (sendBtn && messageInput) {
    sendBtn.addEventListener("click", () => {
        if (sendChatMessage(messageInput.value)) {
            messageInput.value = "";
            messageInput.focus();
        }
    });
}

document.querySelectorAll(".chat-item").forEach((item) => {
    item.addEventListener("click", () => setActiveChat(item));
});

syncInitialAvatars();

const initialActive = document.querySelector(".chat-item.active") || document.querySelector(".chat-item");
if (initialActive) {
    setActiveChat(initialActive);
} else {
    syncChatViewport();
}

loadCurrentUser();