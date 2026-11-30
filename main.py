# Импорты
from contextlib import asynccontextmanager
import os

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
from sqlalchemy import String, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
import uvicorn

# Бд
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

DATABASE_URL = f"sqlite:///{os.path.join(BASE_DIR, 'anonmes.db')}"
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError("SECRET_KEY is not set in .env")

COOKIE_NAME = "anonmes_session"
COOKIE_MAX_AGE = 60 * 60 * 24 * 7  # 7 дней


engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
serializer = URLSafeTimedSerializer(SECRET_KEY)
password_hash = PasswordHash.recommended()


def hash_password(plain_password: str) -> str:
    return password_hash.hash(plain_password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hash.verify(plain_password, hashed_password)


def set_auth_cookie(response: Response, user_id: int) -> None:
    token = serializer.dumps({"user_id": user_id})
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

def get_current_user(request: Request, db: Session = Depends(get_db)) -> Users | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None

    try:
        payload = serializer.loads(token, max_age=COOKIE_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None

    user_id = payload.get("user_id")
    if not isinstance(user_id, int):
        return None

    return db.scalar(select(Users).where(Users.id == user_id))

# Фастапи
@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(
    lifespan=lifespan,
    docs_url=None,       # /docs (Swagger UI)
    redoc_url=None,      # /redoc
    openapi_url=None,    # /openapi.json
)
app.mount("/static", StaticFiles(directory=os.path.join(BASE_DIR, "static")), name="static")


@app.get("/")
def get_main_page(user: Users | None = Depends(get_current_user)):
    if user is None:
        return RedirectResponse(url="/register", status_code=302)
    return FileResponse(os.path.join(BASE_DIR, "templates", "index.html"))

class AuthRequest(BaseModel):
    name: str
    username: str
    password: str

@app.get("/register")
def registration():
    
    return FileResponse(os.path.join(BASE_DIR, "templates", "register.html"))

@app.post("/register")
def reg(data: AuthRequest, response: Response, db: Session = Depends(get_db)):
    check_name = data.name.strip()
    check_username = data.username.strip()
    
    if not check_name or not check_username or not data.password:
        raise HTTPException(status_code=400, detail="Заполни все поля")

    exists = db.scalar(select(Users).where(Users.username == check_username))
    if exists:
        raise HTTPException(status_code=400, detail="Этот юзернейм занят")

    user = Users(name=check_name, username= check_username, password = hash_password(data.password))
    db.add(user)
    db.commit()
    db.refresh(user)

    set_auth_cookie(response, user.id)
    return {"id": user.id, "username": user.username, "name": user.name}



@app.get("/login")
def log():
    return FileResponse(os.path.join(BASE_DIR, "templates", "login.html"))


class loginSchema(BaseModel):
    username: str
    password: str
    
@app.post("/login")
def login(data: loginSchema, response: Response,db: Session = Depends(get_db)):
    check_username = data.username
    if not check_username or not data.password:
        raise HTTPException(status_code=400, detail="Введи логин и пароль")
    proverka = db.scalar(select(Users).where(Users.username == check_username))
    if not proverka or not verify_password(data.password, proverka.password):
        raise HTTPException(status_code=401, detail="Неверный логин или пароль")         

    redirect = RedirectResponse(url="/", status_code=303)
    set_auth_cookie(redirect, proverka.id)
    return redirect



class searchUser(BaseModel):
    username: str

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
def delete_account(response: Response, db: Session = Depends(get_db), current_user: Users | None = Depends(get_current_user)):
    if current_user is None:
            raise HTTPException(status_code=401, detail="Не авторизован")

    user = db.scalar(select(Users).where(Users.id == current_user.id))
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    db.delete(user)
    db.commit()
    response.delete_cookie(key=COOKIE_NAME, path="/", samesite="lax")
    return {"status": "deleted"}


@app.post("/logout")
def logout(response: Response):
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
    )
    return {"status": "logged_out"}


class ChangePassword(BaseModel):
    old_pass: str = Field(min_length=1, max_length=128)
    new_pass: str = Field(min_length=1, max_length=128)


@app.put("/api/password")
def change_pass(
    data: ChangePassword,
    db: Session = Depends(get_db),
    current_user: Users | None = Depends(get_current_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Не авторизован")

    check_old_pass = data.old_pass.strip()
    check_new_pass = data.new_pass.strip()
    if not check_old_pass or not check_new_pass:
        raise HTTPException(status_code=400, detail="Поле не может быть пустым")

    if check_old_pass == check_new_pass:
        raise HTTPException(status_code=400, detail="Новый пароль должен отличаться от старого")

    user = db.scalar(select(Users).where(Users.id == current_user.id))
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    if not verify_password(check_old_pass, user.password):
        raise HTTPException(status_code=400, detail="Неверный текущий пароль")

    user.password = hash_password(check_new_pass)
    db.commit()

    return {"message": "Пароль успешно изменён"}


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)