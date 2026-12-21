import nox
from nox.sessions import Session

# Project requires Python >=3.11
PYTHON_VERSIONS = ["3.11", "3.12"]
DEV_TEST_DEPS = [
    "pytest>=8.4.0",
    "pytest-asyncio>=1.0.0",
    "pytest-timeout>=2.0.0",
    "httpx>=0.28.0",
]


@nox.session(python=PYTHON_VERSIONS)
def test(session: Session) -> None:
    """Run the full backend test suite."""
    session.install("-e", ".", *DEV_TEST_DEPS)
    session.run("pytest", "freemocap/tests", "-v")


@nox.session(python="3.12")
def test_contracts(session: Session) -> None:
    """Run HTTP, API contract, and WebSocket transport tests."""
    session.install("-e", ".", *DEV_TEST_DEPS)
    session.run(
        "pytest",
        "freemocap/tests/http",
        "freemocap/tests/test_api_contract.py",
        "freemocap/tests/test_control_routes.py",
        "freemocap/tests/test_message_model.py",
        "freemocap/tests/test_frame_relay.py",
        "freemocap/tests/test_log_relay.py",
        "freemocap/tests/test_websocket_disconnect.py",
        "freemocap/tests/test_websocket_framerate.py",
        "freemocap/tests/test_camera_only_websocket.py",
        "-v",
    )


@nox.session(python=False)
def test_ui(session: Session) -> None:
    """Run the frontend TypeScript and SDK test suite (no Python needed)."""
    with session.cd("freemocap-ui"):
        session.run("npm", "run", "test", external=True)


@nox.session(python="3.12")
def test_all(session: Session) -> None:
    """Run backend tests, then frontend tests."""
    session.install("-e", ".", *DEV_TEST_DEPS)
    session.run("pytest", "freemocap/tests", "-v")
    with session.cd("freemocap-ui"):
        session.run("npm", "run", "test", external=True)


@nox.session(python="3.12")
def coverage(session: Session) -> None:
    """Run a coverage report on the backend tests."""
    session.install("-e", ".", *DEV_TEST_DEPS, "pytest-cov")
    session.run("pytest", "--cov=freemocap", "freemocap/tests", "-v")


@nox.session(python="3.12")
def lint(session: Session) -> None:
    """Lint with ruff."""
    session.install("ruff")
    session.run("ruff", "check", "freemocap/")