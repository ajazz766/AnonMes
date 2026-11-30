const searchInput = document.getElementById("search-input");
const chatList = document.getElementById("chat-list");
const chatUserName = document.getElementById("chat-user-name");
const messagesContainer = document.getElementById("messages-container");
const searchErrorEl = document.getElementById("search-error");

let currentUsername = null;
let activeUsername = null;
let searchNoticeTimer = null;
const messagesByUser = {};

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

async function loadCurrentUser() {
    try {
        const res = await fetch("/me");
        if (res.ok) {
            const me = await res.json();
            currentUsername = me.username;
        }
    } catch (err) {
        console.error("Не удалось получить текущего юзера:", err);
    }
}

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
}

function setActiveChat(item) {
    if (!item) return;

    document.querySelectorAll(".chat-item").forEach((el) => el.classList.remove("active"));
    item.classList.add("active");

    activeUsername = item.dataset.username || null;

    const name = item.dataset.name || item.dataset.username;
    if (chatUserName) {
        chatUserName.textContent = name;
    }

    renderMessages(activeUsername);
}

function addUserToList(user) {
    if (currentUsername && user.username === currentUsername) {
        showSearchNotice("Нельзя добавить самого себя");
        return;
    }

    const existing = chatList.querySelector(`[data-username="${CSS.escape(user.username)}"]`);
    if (existing) {
        setActiveChat(existing);
        return;
    }

    const item = document.createElement("div");
    item.className = "chat-item";
    item.dataset.username = user.username;
    item.dataset.name = user.name;

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = user.name.slice(0, 2).toUpperCase();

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
    setActiveChat(item);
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
            showSearchNotice(data.detail || "Пользователь не найден");
            return;
        }

        clearSearchNotice();
        addUserToList(data);
        searchInput.value = "";
    } catch (err) {
        console.error("Ошибка запроса:", err);
        showSearchNotice("Ошибка сети при поиске");
    }
});

// Переключение между чатами
document.querySelectorAll(".chat-item").forEach((item) => {
    item.addEventListener("click", () => setActiveChat(item));
});

const initialActive = document.querySelector(".chat-item.active") || document.querySelector(".chat-item");
if (initialActive) {
    setActiveChat(initialActive);
}

loadCurrentUser();