"""ASGI entry point for the Happain backend."""

from typing import Literal

from fastapi import FastAPI

app = FastAPI(title="Happain Backend")


@app.get("/health")
async def health() -> dict[str, Literal["ok"]]:
    """Indicate that the API process can serve requests."""
    return {"status": "ok"}
