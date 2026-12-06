"""Provider-backed asynchronous LLM client with zero-cost local, Ollama, and LangChain cloud support."""
from __future__ import annotations

import hashlib
import itertools
import json
import math
import re
from typing import Any

import httpx

from src.config import get_settings
from src.core.exceptions import LLMError

VECTOR_SIZE = 768


def semantic_hash_embedding(text: str, dimensions: int = VECTOR_SIZE) -> list[float]:
    """Build a deterministic L2-normalized token/ngram hash embedding with zero external dependencies."""
    vector = [0.0] * dimensions
    normalized = text.lower()
    tokens = re.findall(r"[a-z0-9_]+", normalized)
    features: list[tuple[str, float]] = [(f"tok:{tok}", 2.0) for tok in tokens]
    for left, right in itertools.pairwise(tokens):
        features.append((f"bi:{left}_{right}", 1.5))
    compact = re.sub(r"\s+", " ", normalized).strip()
    for index in range(max(0, len(compact) - 2)):
        features.append((f"tri:{compact[index:index + 3]}", 0.5))
    if not features:
        features.append(("empty", 1.0))
    for feature, weight in features:
        digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
        bucket = int.from_bytes(digest[:4], "big") % dimensions
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vector[bucket] += sign * weight
    norm = math.sqrt(sum(value * value for value in vector))
    if norm > 0:
        return [value / norm for value in vector]
    return vector


class LLMClient:
    """Create chat and embedding calls via local deterministic, Ollama, or LangChain cloud providers."""

    def __init__(self) -> None:
        self.settings = get_settings()

    def _chat_model(self, temperature: float, max_tokens: int) -> Any:
        provider = self.settings.AEGIS_LLM_PROVIDER
        model_name = self.settings.AEGIS_LLM_MODEL
        try:
            if provider == "openai":
                if not self.settings.AEGIS_OPENAI_API_KEY:
                    raise LLMError("AEGIS_OPENAI_API_KEY is required for the OpenAI provider")
                from langchain_openai import ChatOpenAI

                return ChatOpenAI(
                    model=model_name,
                    api_key=self.settings.AEGIS_OPENAI_API_KEY,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    timeout=self.settings.AEGIS_LLM_TIMEOUT,
                )
            if provider == "anthropic":
                if not self.settings.AEGIS_ANTHROPIC_API_KEY:
                    raise LLMError("AEGIS_ANTHROPIC_API_KEY is required for the Anthropic provider")
                from langchain_anthropic import ChatAnthropic

                return ChatAnthropic(
                    model_name=model_name,
                    api_key=self.settings.AEGIS_ANTHROPIC_API_KEY,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    timeout=self.settings.AEGIS_LLM_TIMEOUT,
                    stop=None,
                )
            if provider == "google":
                if not self.settings.AEGIS_GOOGLE_API_KEY:
                    raise LLMError("AEGIS_GOOGLE_API_KEY is required for the Google provider")
                from langchain_google_genai import ChatGoogleGenerativeAI

                return ChatGoogleGenerativeAI(
                    model=model_name,
                    google_api_key=self.settings.AEGIS_GOOGLE_API_KEY,
                    temperature=temperature,
                    max_output_tokens=max_tokens,
                    timeout=self.settings.AEGIS_LLM_TIMEOUT,
                )
            raise LLMError("Unsupported LLM provider", {"provider": provider})
        except LLMError:
            raise
        except Exception as exc:
            raise LLMError("Unable to initialize configured LangChain provider", {"provider": provider}) from exc

    async def generate(
        self,
        prompt: str,
        system: str | None = None,
        temperature: float = 0.3,
        max_tokens: int = 2048,
        expect_json: bool = False,
    ) -> str:
        """Generate text asynchronously using local, Ollama, or configured LangChain cloud provider."""
        provider = self.settings.AEGIS_LLM_PROVIDER
        if provider == "local":
            return self._local_generate(prompt, expect_json=expect_json)
        if provider == "ollama":
            return await self._ollama_generate(prompt, system=system, temperature=temperature, expect_json=expect_json)

        messages: list[tuple[str, str]] = []
        if system:
            messages.append(("system", system))
        messages.append(("human", prompt))
        try:
            response = await self._chat_model(temperature, max_tokens).ainvoke(messages)
            content = response.content
            if isinstance(content, list):
                content = "".join(
                    str(part.get("text", "")) if isinstance(part, dict) else str(part)
                    for part in content
                )
            if not isinstance(content, str):
                raise LLMError("Provider response did not contain text")
            return self._extract_json(content) if expect_json else content
        except LLMError:
            raise
        except Exception as exc:
            raise LLMError("LLM generation failed", {"provider": provider}) from exc

    def _local_generate(self, prompt: str, expect_json: bool = False) -> str:
        """Deterministic zero-cost local response synthesizer (fails closed for ambiguous JSON planners)."""
        if expect_json:
            raise LLMError("Deterministic local mode delegates structured planning to agent rules")
        if "Based on this context:" in prompt and ", answer:" in prompt:
            context_part, question_part = prompt.split(", answer:", 1)
            context_text = context_part.replace("Based on this context:", "").strip()
            if not context_text:
                return (
                    f"No matching knowledge was found yet for: {question_part.strip()}. "
                    "Upload a dataset, run a governed pipeline, or record an approval to populate project knowledge."
                )
            lines = [line.strip() for line in context_text.splitlines() if line.strip()][:4]
            return "Based on recorded platform knowledge:\n- " + "\n- ".join(lines)
        return "Local zero-cost engine active."

    async def _ollama_generate(
        self,
        prompt: str,
        system: str | None = None,
        temperature: float = 0.3,
        expect_json: bool = False,
    ) -> str:
        """Invoke a free local Ollama server."""
        messages: list[dict[str, str]] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": prompt})
        payload: dict[str, Any] = {
            "model": self.settings.AEGIS_OLLAMA_MODEL or self.settings.AEGIS_LLM_MODEL,
            "messages": messages,
            "stream": False,
            "options": {"temperature": temperature},
        }
        if expect_json:
            payload["format"] = "json"
        url = self.settings.AEGIS_OLLAMA_URL.rstrip("/") + "/api/chat"
        try:
            async with httpx.AsyncClient(timeout=float(self.settings.AEGIS_LLM_TIMEOUT)) as client:
                response = await client.post(url, json=payload)
                response.raise_for_status()
                content = response.json().get("message", {}).get("content", "")
        except Exception as exc:
            raise LLMError("Ollama generation failed", {"url": url, "error": str(exc)}) from exc
        if not isinstance(content, str) or not content.strip():
            raise LLMError("Ollama returned an empty response")
        return self._extract_json(content) if expect_json else content

    async def embed(self, text: str, model: str | None = None) -> list[float]:
        """Generate a 768-dimensional embedding via local semantic hashing, Ollama, or OpenAI."""
        provider = self.settings.AEGIS_EMBEDDING_PROVIDER
        if provider == "local":
            return semantic_hash_embedding(text, VECTOR_SIZE)
        if provider == "ollama":
            url = self.settings.AEGIS_OLLAMA_URL.rstrip("/") + "/api/embeddings"
            embed_model = model if model and model != "local-hash-768" else "nomic-embed-text"
            try:
                async with httpx.AsyncClient(timeout=float(self.settings.AEGIS_LLM_TIMEOUT)) as client:
                    response = await client.post(url, json={"model": embed_model, "prompt": text})
                    response.raise_for_status()
                    vector = response.json().get("embedding", [])
            except Exception as exc:
                raise LLMError("Ollama embedding failed", {"url": url, "error": str(exc)}) from exc
            if len(vector) != VECTOR_SIZE:
                raise LLMError("Ollama embedding returned unexpected dimension", {"dimension": len(vector)})
            return [float(value) for value in vector]

        if not self.settings.AEGIS_OPENAI_API_KEY:
            raise LLMError("AEGIS_OPENAI_API_KEY is required for the configured embedding provider")
        try:
            from langchain_openai import OpenAIEmbeddings

            embeddings = OpenAIEmbeddings(
                model=model or self.settings.AEGIS_EMBEDDING_MODEL,
                dimensions=VECTOR_SIZE,
                api_key=self.settings.AEGIS_OPENAI_API_KEY,
                request_timeout=self.settings.AEGIS_LLM_TIMEOUT,
            )
            vector = await embeddings.aembed_query(text)
            if len(vector) != VECTOR_SIZE:
                raise LLMError("Embedding provider returned an unexpected vector dimension", {"dimension": len(vector)})
            return [float(value) for value in vector]
        except LLMError:
            raise
        except Exception as exc:
            raise LLMError("Embedding generation failed", {"provider": provider}) from exc

    @staticmethod
    def _extract_json(content: str) -> str:
        """Extract valid JSON from raw or fenced model output."""
        candidates = re.findall(r"\x60\x60\x60(?:json)?\s*(.*?)\x60\x60\x60", content, flags=re.DOTALL | re.IGNORECASE)
        candidates.append(content)
        for candidate in candidates:
            candidate = candidate.strip()
            try:
                json.loads(candidate)
                return candidate
            except json.JSONDecodeError:
                continue
        raise LLMError("LLM response did not contain valid JSON", {"content": content[:500]})

    async def close(self) -> None:
        """LangChain creates request-scoped clients; no persistent client is held here."""
        return None
