"""
Stop the server, or start it again in a new process.
"""
import logging

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from skellycam.core.camera_group.camera_group_manager import close_camera_groups

logger = logging.getLogger(__name__)

shutdown_router = APIRouter(tags=["App"])


@shutdown_router.post(
    "/shutdown",
    summary="Gracefully shutdown the server",
    response_model=dict[str, str]
)
async def shutdown_server(
        request: Request,
) -> JSONResponse:
    """
    Initiate graceful server shutdown.

    This endpoint triggers a graceful shutdown of the entire FreeMoCap system,
    including all camera groups and the server itself.

    Returns:
        JSON response confirming shutdown initiation
    """
    logger.info(f"Shutdown requested via API - {request.url}")
    request.app.state.server_process.reset_requested = False
    request.app.state.server_process.end_in_time()

    # The server supervisor observes this flag and runs graceful shutdown.
    await close_camera_groups()
    request.app.state.global_kill_flag.value = True
    logger.info("Requested server shutdown")
    return JSONResponse(
        content={
            "status": "shutdown_initiated",
            "message": "Server shutting down. Goodbye! 👋"
        },
        status_code=200
    )


@shutdown_router.post(
    "/reset",
    status_code=202,
    summary="Start the server again in a new process",
)
async def reset_server(
        request: Request,
) -> dict[str, str]:
    """
    Reset everything: this server process ends and a new one starts on the same port.

    The response comes first. A running recording is saved, all other jobs are stopped.
    The websocket closes; after reconnecting, `server_pid` in the app state is that of the new process.
    """
    server_process = request.app.state.server_process
    if not server_process.can_reset:
        raise HTTPException(
            status_code=409,
            detail="This server runs without the process that would start it again, as under a debugger. "
                   "Stop it and start it again.",
        )
    logger.info(f"Reset requested via API - {request.url}")
    server_process.reset()
    return {"status": "reset_initiated", "message": "The server ends and starts again in a new process."}
