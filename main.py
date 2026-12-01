from collections import defaultdict, deque
from contextlib import asynccontextmanager
import json
import os
import time

from dotenv import load_dotenv
from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from pwdlib import PasswordHash
from pydantic import BaseModel, Field
from sqlalchemy import Integer, String, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
import uvicorn

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

DATABASE_URL = f"sqlite:///{os.path.join(BASE_DIR, 'anonmes.db')}"
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError("SECRET_KEY is not set in .env")

COOKIE_NAME = "anonmes_session"
COOKIE_MAX_AGE = 60 * 60 * 24 * 7  # 7 дней

MAX_MESSAGE_LENGTH = 2000
MAX_CONNECTIONS_PER_USER = 5
RATE_LIMIT_MAX_MESSAGES = 10
RATE_LIMIT_WINDOW_SECONDS = 5.0

AUTH_RATE_LIMIT_MAX = 10
AUTH_RATE_LIMIT_WINDOW = 60.0

raw_origins = os.getenv(
    "ALLOWED_ORIGINS",
    "http://127.0.0.1:8000,http://localhost:8000",
)
ALLOWED_ORIGINS = {o.strip().rstrip("/") for o in raw_origins.split(",") if o.strip()}


engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
serializer = URLSafeTimedSerializer(SECRET_KEY)
password_hash = PasswordHash.recommended()

_auth_attempts: dict[str, deque[float]] = defaultdict(deque)


def check_auth_rate_limit(request: Request, bucket: str) -> None:
    ip = request.client.host if request.client else "unknown"
    key = f"{bucket}:{ip}"
    now = time.monotonic()
    q = _auth_attempts[key]
    while q and now - q[0] > AUTH_RATE_LIMIT_WINDOW:
        q.popleft()
    if len(q) >= AUTH_RATE_LIMIT_MAX:
        raise HTTPException(
            status_code=429,
            detail="Слишком много попыток, подожди минуту",
        )
    q.append(now)


def hash_password(plain_password: str) -> str:
    return password_hash.hash(plain_password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hash.verify(plain_password, hashed_password)


def set_auth_cookie(response: Response, user_id: int, session_version: int) -> None:
    token = serializer.dumps({"user_id": user_id, "ver": session_version})
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
    )


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class Users(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True)
    password: Mapped[str] = mapped_column(String(255))
    session_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)


def get_user_by_token(token: str | None, db: Session) -> Users | None:
    if not token:
        return None

    try:
        payload = serializer.loads(token, max_age=COOKIE_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None

    user_id = payload.get("user_id")
    token_ver = payload.get("ver")
    if not isinstance(user_id, int) or not isinstance(token_ver, int):
        return None

    user = db.scalar(select(Users).where(Users.id == user_id))
    if user is None or user.session_version != token_ver:
        return None

    return user


def get_current_user(request: Request, db: Session = Depends(get_db)) -> Users | None:
    return get_user_by_token(request.cookies.get(COOKIE_NAME), db)


def get_ws_user(websocket: WebSocket) -> Users | None:
    token = websocket.cookies.get(COOKIE_NAME)
    with SessionLocal() as db:
        return get_user_by_token(token, db)


def is_origin_allowed(websocket: WebSocket) -> bool:
    origin = websocket.headers.get("origin")
    if not origin:
        return False
    return origin.strip().rstrip("/") in ALLOWED_ORIGINS


class ConnectionManager:
    def __init__(self) -> None:
        self.active_connections: dict[int, set[WebSocket]] = {}
        self.user_id_by_username: dict[str, int] = {}
        self.username_by_user_id: dict[int, str] = {}
        self.allowed_senders: dict[int, set[int]] = {}
        self.blocked_senders: dict[int, set[int]] = {}

    def can_connect(self, user_id: int) -> bool:
        current = self.active_connections.get(user_id)
        return not current or len(current) < MAX_CONNECTIONS_PER_USER

    async def connect(self, user: Users, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.setdefault(user.id, set()).add(websocket)
        self.user_id_by_username[user.username] = user.id
        self.username_by_user_id[user.id] = user.username

    def disconnect(self, user_id: int, websocket: WebSocket) -> None:
        sockets = self.active_connections.get(user_id)
        if not sockets:
            return
        sockets.discard(websocket)
        if not sockets:
            self.active_connections.pop(user_id, None)
            old_username = self.username_by_user_id.pop(user_id, None)
            if old_username and self.user_id_by_username.get(old_username) == user_id:
                self.user_id_by_username.pop(old_username, None)

    async def close_user_connections(self, user_id: int, code: int = 4001) -> None:
        sockets = list(self.active_connections.pop(user_id, set()))
        old_username = self.username_by_user_id.pop(user_id, None)
        if old_username and self.user_id_by_username.get(old_username) == user_id:
            self.user_id_by_username.pop(old_username, None)

        for ws in sockets:
            try:
                await ws.close(code=code)
            except Exception:
                pass

    def allow_sender(self, recipient_id: int, sender_id: int) -> None:
        self.blocked_senders.setdefault(recipient_id, set()).discard(sender_id)
        self.allowed_senders.setdefault(recipient_id, set()).add(sender_id)

    def block_sender(self, recipient_id: int, sender_id: int) -> None:
        self.allowed_senders.setdefault(recipient_id, set()).discard(sender_id)
        self.blocked_senders.setdefault(recipient_id, set()).add(sender_id)

    def is_sender_allowed(self, recipient_id: int, sender_id: int) -> bool:
        if sender_id in self.blocked_senders.get(recipient_id, set()):
            return False
        return sender_id in self.allowed_senders.get(recipient_id, set())

    def is_sender_blocked(self, recipient_id: int, sender_id: int) -> bool:
        return sender_id in self.blocked_senders.get(recipient_id, set())

    async def send_to_user_id(self, target_user_id: int, payload: dict) -> bool:
        sockets = self.active_connections.get(target_user_id)
        if not sockets:
            return False

        dead: list[WebSocket] = []
        delivered = False

        for ws in list(sockets):
            try:
                await ws.send_json(payload)
                delivered = True
            except Exception:
                dead.append(ws)

        for ws in dead:
            self.disconnect(target_user_id, ws)

        return delivered


manager = ConnectionManager()


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.mount("/static", StaticFiles(directory=os.path.join(BASE_DIR, "static")), name="static")


@app.get("/")
def get_main_page(user: Users | None = Depends(get_current_user)):
    if user is None:
        return RedirectResponse(url="/register", status_code=302)
    return FileResponse(os.path.join(BASE_DIR, "templates", "index.html"))


class AuthRequest(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    username: str = Field(min_length=1, max_length=50)
    password: str = Field(min_length=6, max_length=128)


@app.get("/register")
def registration():
    return FileResponse(os.path.join(BASE_DIR, "templates", "register.html"))


@app.post("/register")
def reg(
    data: AuthRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request, "register")

    check_name = data.name.strip()
    check_username = data.username.strip()

    if not check_name or not check_username or not data.password:
        raise HTTPException(status_code=400, detail="Заполни все поля")

    exists = db.scalar(select(Users).where(Users.username == check_username))
    if exists:
        raise HTTPException(status_code=400, detail="Этот юзернейм занят")

    user = Users(
        name=check_name,
        username=check_username,
        password=hash_password(data.password),
        session_version=1,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    set_auth_cookie(response, user.id, user.session_version)
    return {"id": user.id, "username": user.username, "name": user.name}


@app.get("/login")
def log():
    return FileResponse(os.path.join(BASE_DIR, "templates", "login.html"))


class loginSchema(BaseModel):
    username: str = Field(min_length=1, max_length=50)
    password: str = Field(min_length=1, max_length=128)


@app.post("/login")
def login(
    data: loginSchema,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request, "login")

    check_username = data.username.strip()
    if not check_username or not data.password:
        raise HTTPException(status_code=400, detail="Введи логин и пароль")

    proverka = db.scalar(select(Users).where(Users.username == check_username))
    if not proverka or not verify_password(data.password, proverka.password):
        raise HTTPException(status_code=401, detail="Неверный логин или пароль")

    redirect = RedirectResponse(url="/", status_code=303)
    set_auth_cookie(redirect, proverka.id, proverka.session_version)
    return redirect


class searchUser(BaseModel):
    username: str = Field(min_length=1, max_length=50)


@app.get("/me")
def get_me(current_user: Users | None = Depends(get_current_user)):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")
    return {
        "id": current_user.id,
        "name": current_user.name,
        "username": current_user.username,
    }


@app.post("/searchUser")
def search(
    data: searchUser,
    db: Session = Depends(get_db),
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")

    username = data.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="Введи никнейм")

    if username == current_user.username:
        raise HTTPException(status_code=400, detail="Нельзя добавить самого себя")

    result = db.scalar(select(Users).where(Users.username == username))
    if not result:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    manager.allow_sender(current_user.id, result.id)

    return {
        "name": result.name,
        "username": result.username,
    }


class ProfileUpdate(BaseModel):
    old_name: str | None = None
    new_name: str = Field(..., min_length=1, max_length=50)


@app.put("/api/profile")
def rename(
    data: ProfileUpdate,
    db: Session = Depends(get_db),
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")

    new_name = data.new_name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Имя не может быть пустым")

    if new_name == current_user.name:
        raise HTTPException(status_code=400, detail="Вы ввели такое же имя")

    user = db.scalar(select(Users).where(Users.id == current_user.id))
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    user.name = new_name
    db.commit()
    db.refresh(user)

    return {
        "id": user.id,
        "name": user.name,
        "username": user.username,
    }


@app.delete("/me")
async def delete_account(
    response: Response,
    db: Session = Depends(get_db),
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")

    user = db.scalar(select(Users).where(Users.id == current_user.id))
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    user_id = user.id
    await manager.close_user_connections(user_id, code=4001)
    manager.allowed_senders.pop(user_id, None)
    manager.blocked_senders.pop(user_id, None)

    db.delete(user)
    db.commit()
    response.delete_cookie(key=COOKIE_NAME, path="/", samesite="lax")
    return {"status": "deleted"}


@app.post("/logout")
async def logout(
    response: Response,
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is not None:
        await manager.close_user_connections(current_user.id, code=4001)
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
    )
    return {"status": "logged_out"}


class ChangePassword(BaseModel):
    old_pass: str = Field(min_length=1, max_length=128)
    new_pass: str = Field(min_length=6, max_length=128)


@app.put("/api/password")
async def change_pass(
    data: ChangePassword,
    response: Response,
    db: Session = Depends(get_db),
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")

    if not data.old_pass or not data.new_pass:
        raise HTTPException(status_code=400, detail="Поле не может быть пустым")

    if data.old_pass == data.new_pass:
        raise HTTPException(status_code=400, detail="Новый пароль должен отличаться от старого")

    user = db.scalar(select(Users).where(Users.id == current_user.id))
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    if not verify_password(data.old_pass, user.password):
        raise HTTPException(status_code=400, detail="Неверный текущий пароль")

    user.password = hash_password(data.new_pass)
    user.session_version += 1
    db.commit()
    db.refresh(user)

    set_auth_cookie(response, user.id, user.session_version)
    await manager.close_user_connections(user.id, code=4001)

    return {"message": "Пароль успешно изменён"}


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    if not is_origin_allowed(websocket):
        await websocket.close(code=1008)
        return

    current_user = get_ws_user(websocket)
    if current_user is None:
        await websocket.close(code=1008)
        return

    if not manager.can_connect(current_user.id):
        await websocket.close(code=1008)
        return

    user_id = current_user.id
    username = current_user.username
    await manager.connect(current_user, websocket)
    timestamps: deque[float] = deque()

    try:
        while True:
            raw = await websocket.receive_text()

            if len(raw) > MAX_MESSAGE_LENGTH * 2:
                await websocket.send_json({"type": "error", "detail": "Слишком большой фрейм"})
                continue

            now = time.monotonic()
            while timestamps and now - timestamps[0] > RATE_LIMIT_WINDOW_SECONDS:
                timestamps.popleft()
            if len(timestamps) >= RATE_LIMIT_MAX_MESSAGES:
                await websocket.send_json({"type": "error", "detail": "Слишком много сообщений, подожди"})
                continue
            timestamps.append(now)

            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "detail": "Некорректный JSON"})
                continue

            if not isinstance(data, dict):
                await websocket.send_json({"type": "error", "detail": "Ожидается JSON-объект"})
                continue

            action = data.get("action") or "message"

            if action in ("allow_user", "block_user"):
                target_username = data.get("username")
                if not isinstance(target_username, str) or not target_username.strip():
                    await websocket.send_json({"type": "error", "detail": "Некорректный username"})
                    continue
                target_clean = target_username.strip()
                with SessionLocal() as db:
                    target_user = db.scalar(select(Users).where(Users.username == target_clean))
                if not target_user:
                    await websocket.send_json({"type": "error", "detail": "Пользователь не найден"})
                    continue

                if action == "allow_user":
                    manager.allow_sender(user_id, target_user.id)
                    manager.allow_sender(target_user.id, user_id)
                else:
                    manager.block_sender(user_id, target_user.id)
                continue

            raw_to = data.get("to")
            raw_text = data.get("text")

            if not isinstance(raw_to, str) or not isinstance(raw_text, str):
                await websocket.send_json({"type": "error", "detail": "Поля 'to' и 'text' должны быть строками"})
                continue

            to_username = raw_to.strip()
            text = raw_text.strip()

            if not to_username or not text:
                await websocket.send_json({"type": "error", "detail": "Нужны поля 'to' и 'text'"})
                continue

            if len(text) > MAX_MESSAGE_LENGTH:
                await websocket.send_json({
                    "type": "error",
                    "detail": f"Максимум {MAX_MESSAGE_LENGTH} символов",
                })
                continue

            if to_username == username:
                await websocket.send_json({"type": "error", "detail": "Нельзя отправить сообщение самому себе"})
                continue

            with SessionLocal() as db:
                sender_db = db.scalar(select(Users).where(Users.id == user_id))
                recipient_db = db.scalar(select(Users).where(Users.username == to_username))

            if sender_db is None:
                await websocket.close(code=4001)
                break

            if recipient_db is None:
                await websocket.send_json({"type": "error", "detail": "Получатель не найден"})
                continue

            if manager.is_sender_blocked(recipient_db.id, sender_db.id):
                await websocket.send_json({
                    "type": "status",
                    "to": to_username,
                    "status": "blocked",
                })
                continue

            requires_consent = not manager.is_sender_allowed(recipient_db.id, sender_db.id)

            payload = {
                "type": "message_request" if requires_consent else "message",
                "from": sender_db.username,
                "from_name": sender_db.name,
                "to": recipient_db.username,
                "text": text,
            }

            delivered = await manager.send_to_user_id(recipient_db.id, payload)
            if not delivered:
                await websocket.send_json({
                    "type": "status",
                    "to": to_username,
                    "status": "offline",
                })
    except WebSocketDisconnect:
        pass
    finally:
        manager.disconnect(user_id, websocket)


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)