# Sound is blue

**Website:** [soundisblue.com](https://soundisblue.com)

<img src="docs/assets/soundisblue-cover.webp" alt="Sound is blue: soundscape with acoustic metrics and impulse responses over a 3D office model" width="800">

A web application for populating architectural models with contextualized sounds, enabling acoustic simulation and spatial audio rendering. Upload a 3D model (.3dm, .obj, .stl, .glb or .ply), assign acoustic materials, simulate room acoustics, and generate immersive soundscapes with AI-powered audio.

## Prerequisites

- **Python 3.11** (recommended using Conda)
- **CUDA 12.1** (for GPU-accelerated audio generation with PyTorch)
- **Node.js 18+** and **npm** (or pnpm)


## Installation

### 1. Clone the Repository

```bash
git clone https://github.com/gramaziokohler/soundisblue.git
cd soundisblue
```

### 2. Backend Setup

```bash
# Create and activate the Mamba/Conda environment
conda create -n soundisblue python=3.11 -c conda-forge
conda activate soundisblue

# Install dependencies
pip install uv
uv pip install -r requirements.txt --index-strategy unsafe-best-match

# (optional) Install your favorite LLM API. (You will need an API token key to use it, explained later)
pip install google-genai
# or / and
pip install anthropic openai
# or / and
pip install openai    

```

### 3. Frontend Setup

install nodeJS from https://nodejs.org

```bash
cd frontend
npm install
```


## Running the Application

Start both servers in separate terminals:

**Terminal 1 - Backend:**

```bash
conda activate soundisblue
cd backend
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Backend API runs at: `http://localhost:8000`

**Terminal 2 - Frontend:**

```bash
cd frontend
npm run dev
```

Frontend runs at: `http://localhost:3000`


### Optional API Keys (LLM providers)

At least one LLM package must be installed (see Backend Setup) to use text/prompt generation. Keys can be set two ways:

Fill in the key(s) in ./soundisblue/.env :
```env
GOOGLE_API_KEY="your_key_here"
OPENAI_API_KEY="your_key_here"
ANTHROPIC_API_KEY="your_key_here"
```

**Links (Choose your prefered provider)**

| Key | Provider | Get it from |
|-----|----------|-------------|
| `GOOGLE_API_KEY` | Google Gemini | [Google AI Studio](https://aistudio.google.com/apikey) |
| `OPENAI_API_KEY` | ChatGPT (GPT-4o) | [OpenAI Platform](https://platform.openai.com/api-keys) |
| `ANTHROPIC_API_KEY` | Claude 3.5 Sonnet | [Anthropic Console](https://console.anthropic.com/) |



## Project Structure

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system overview (diagram, data flows, where state lives) and [docs/agents/MAP.md](docs/agents/MAP.md) for a one-line-per-file map.

```
soundisblue/
├── backend/            # FastAPI server (routers, services, utils)
├── frontend/           # Next.js app (components, hooks, lib, contexts)
├── ARCHITECTURE.md     # System overview
└── requirements.txt    # dependencies
```

## Third-party notice

The 3D view uses [`@speckle/viewer`](https://github.com/specklesystems/speckle-server) as a rendering library, under
the Apache License 2.0 (its package declares `Apache-2.0`). The app does not use a Speckle server or account: models
are stored by the app itself. The viewer is pinned to one exact version in `frontend/package.json`.

## Issue Tracker

If you find a bug or have a problem running the code, please file an issue on the [Issue Tracker](https://github.com/gramaziokohler/soundisblue/issues).
