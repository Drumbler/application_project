import os
from pathlib import Path

import uvicorn
from dotenv import load_dotenv


if __name__ == "__main__":
    load_dotenv(Path(__file__).resolve().parents[1] / ".env", encoding="utf-8-sig")
    uvicorn.run("backend.app:app", host="127.0.0.1", port=int(os.getenv("PORT", "18744")))
