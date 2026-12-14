# Happain FastAPI backend

English | [中文](README.zh.md)

## Run locally

Install uv and Python 3.13, then run these commands from the repository root. `uv sync` creates the virtual environment at `backend/.venv` and installs the locked dependencies.

```powershell
cd backend
uv sync --locked
uv run uvicorn main:app --host 127.0.0.1 --port 8000
```

With the server running, check the health endpoint in a second terminal. It returns HTTP 200 and `{"status":"ok"}`.

```powershell
curl.exe -i http://127.0.0.1:8000/health
```

Open [Swagger UI](http://127.0.0.1:8000/docs) to view and try the endpoint.
