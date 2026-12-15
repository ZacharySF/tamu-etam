import os


def main() -> None:
    import uvicorn

    uvicorn.run("etam_predictor.app:app", host=os.environ.get("HOST", "127.0.0.1"),
                port=int(os.environ.get("PORT", "8000")))
