"""
BBC Sound Library Search API

Endpoints for searching and retrieving sounds from the BBC Sound Effects library.
"""

import os
import shutil
import tempfile
import traceback
from pathlib import Path
from typing import List

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from routers.model_deps import SpaceId
from services.bbc_service import search_sounds, download_sound
from config.constants import MAX_SEARCH_RESULTS, TEMP_LIBRARY_DIR
from utils.safe_path import file_in

router = APIRouter(prefix="/api/library", tags=["library"])


class SearchRequest(BaseModel):
    """Request model for sound library search"""
    prompt: str
    max_results: int = MAX_SEARCH_RESULTS


class SearchResult(BaseModel):
    """Individual search result"""
    location: str
    description: str
    category: str
    duration: str
    score: int


class SearchResponse(BaseModel):
    """Response model for search results"""
    success: bool
    results: List[SearchResult]
    count: int


class DownloadRequest(BaseModel):
    """Request model for downloading a sound"""
    location: str
    description: str


@router.post("/search", response_model=SearchResponse)
async def search_library(request: SearchRequest, _space_id: SpaceId):
    """
    Search the BBC Sound Effects library via their public API. Only for a request with a space (401 else).

    Args:
        request: SearchRequest with prompt and optional max_results

    Returns:
        SearchResponse with list of matching sounds
    """
    try:
        print(f"[Library API] Searching for: {request.prompt}")

        results = await run_in_threadpool(search_sounds, request.prompt, request.max_results)

        search_results = [
            SearchResult(
                location=r['location'],
                description=r['description'],
                category=r['category'],
                duration=r['duration'],
                score=r['score']
            )
            for r in results
        ]

        print(f"[Library API] Found {len(search_results)} results")

        return SearchResponse(
            success=True,
            results=search_results,
            count=len(search_results)
        )

    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Search failed")


@router.post("/download")
async def download_library_sound(request: DownloadRequest, _space_id: SpaceId):
    """
    Download a sound from the BBC library. Only for a request with a space (401 else).

    The sound is fetched into a temporary folder of this request alone, streamed to the caller and deleted once the
    response is sent: no other request ever reads it by name.

    Args:
        request: DownloadRequest with location and description

    Returns:
        FileResponse with the downloaded WAV file
    """
    print(f"[Library API] Downloading: {request.location} - {request.description}")

    safe_filename = "".join(
        c if c.isalnum() or c in (' ', '-', '_') else '_'
        for c in request.description
    )[:100]

    os.makedirs(TEMP_LIBRARY_DIR, exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=TEMP_LIBRARY_DIR))
    try:
        # download_sound also names a file after the location next to the output: it must stay in the folder.
        output_path = file_in(folder, f"{request.location}.wav")
        if output_path is None or file_in(folder, f"{request.location}.zip.temp") is None:
            raise HTTPException(status_code=400, detail="Invalid sound location")

        success = await run_in_threadpool(download_sound, request.location, output_path)
        if not success or not output_path.exists():
            raise HTTPException(status_code=404, detail="Sound could not be downloaded")
    except HTTPException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Download failed")

    return FileResponse(
        path=str(output_path),
        media_type="audio/wav",
        filename=f"{safe_filename}.wav",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_filename}.wav"'
        },
        background=BackgroundTask(shutil.rmtree, folder, ignore_errors=True),
    )
