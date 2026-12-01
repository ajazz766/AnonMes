# AnonMes

A lightweight web messenger for fast, private real-time communication without storing chat history on the server.

## Project Idea

Most messengers store entire conversation histories in server databases for years. AnonMes is built around the opposite approach:

- **No server-side history** — messages are relayed directly between users in real time via WebSockets and exist only in the memory of the active session. Close or refresh the page, and the chat is gone.
- **Consent-based messaging** — incoming messages from new users require explicit approval (`Accept` / `Decline`) before a chat is opened.
- **Minimal user data** — all you need is a username and password, with no phone numbers, emails, or third-party account links.
- **Simplicity and control** — users manage their own profile and can permanently delete their account at any time.

## Tech Stack & Security

- **Backend:** FastAPI, SQLAlchemy, Pydantic, SQLite, WebSockets
- **Frontend:** Vanilla JavaScript, HTML, CSS
- **Security:**
  - `HttpOnly` signed session cookies (`SameSite=lax`) with `session_version` invalidation on password change
  - WebSocket `Origin` validation, payload size limits, and per-user connection caps
  - Rate limiting on authentication endpoints and WebSocket message floods

## Running Locally

1. Clone the repository and navigate to the project folder:

   ```bash
   git clone [https://github.com/ajazz766/AnonMes.git](https://github.com/ajazz766/AnonMes.git)
   cd AnonMes
   ```

2. Create and activate a virtual environment:

   ```bash
   python -m venv .venv
   # Windows:
   .venv\Scripts\activate
   # Linux / macOS:
   source .venv/bin/activate
   ```

3. Install dependencies:

   ```bash
   pip install -r requirements.txt
   ```

4. Create a `.env` file in the project root and set a secret key for session signing:

   ```env
   SECRET_KEY=your-secret-key-here
   ```

5. Start the server:

   ```bash
   uvicorn main:app --reload
   ```

Once running, the app will be available at `http://127.0.0.1:8000`.
