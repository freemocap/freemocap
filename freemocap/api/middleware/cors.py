from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware


def cors(app: FastAPI) -> None:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Content-Range", "Accept-Ranges", "ETag", "Mcp-Session-Id"],
    )
