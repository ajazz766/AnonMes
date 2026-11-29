const searchInput = document.getElementById("search-input");
const chatList = document.getElementById("chat-list");
const chatUserName = document.getElementById("chat-user-name");

let currentUsername = null;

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

function setActiveChat(item) {
    document.querySelectorAll(".chat-item").forEach((el) => el.classList.remove("active"));
    item.classList.add("active");

    const name = item.dataset.name || item.dataset.username;
    if (chatUserName) {
        chatUserName.textContent = name;
    }
}

function addUserToList(user) {
    if (currentUsername && user.username === currentUsername) {
        console.warn("Нельзя добавить самого себя");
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
        console.warn("Нельзя добавить самого себя");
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
            console.warn(data.detail || "Пользователь не найден");
            return;
        }

        addUserToList(data);
        searchInput.value = "";
    } catch (err) {
        console.error("Ошибка запроса:", err);
    }
});

loadCurrentUser();