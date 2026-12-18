from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field

Pacing = Literal["fast", "standard", "emotional"]
Aspect = Literal["16:9", "4:3"]


class YoutubeRequest(BaseModel):
    url: str
    kind: Literal["video", "audio"] = "video"


class AutoCutRequest(BaseModel):
    video_ids: List[str]
    pacing: Pacing = "standard"
    target_duration: Optional[float] = Field(default=None, gt=1, le=900)
    bgm_id: Optional[str] = None
    bgm_start: float = 0.0
    use_llm: bool = True
    seed: Optional[int] = None


class Cut(BaseModel):
    video_id: str
    start: float = Field(ge=0)
    duration: float = Field(gt=0.1)


class CreditLine(BaseModel):
    kind: Literal["section", "role", "names", "text", "divider", "spacer"] = "text"
    text: str = ""
    role: str = ""
    names: List[str] = Field(default_factory=list)


class CreditsStyle(BaseModel):
    font_size: int = Field(default=40, ge=14, le=120)  # px at 1080p height
    text_color: str = "#ffffff"
    outline_color: str = "#0a1230"
    section_color: str = "#ffe08a"
    divider_color: str = "#e8c060"
    scroll_mode: Literal["fit", "speed"] = "fit"
    scroll_speed: float = Field(default=90, ge=10, le=600)  # px/sec at 1080p
    font: Literal["gothic", "mincho", "dot"] = "gothic"


class BgmSettings(BaseModel):
    bgm_id: Optional[str] = None
    start: float = Field(default=0.0, ge=0)
    volume: float = Field(default=1.0, ge=0, le=2)
    fade_in: float = Field(default=0.5, ge=0, le=30)
    fade_out: float = Field(default=2.5, ge=0, le=30)


class RenderSettings(BaseModel):
    aspect: Aspect = "16:9"
    resolution: Literal[720, 1080] = 1080
    fps: int = Field(default=30, ge=12, le=60)
    duration: Optional[float] = Field(default=None, gt=0.5, le=900)
    crossfade: float = Field(default=0.0, ge=0, le=1.5)
    keep_source_audio: bool = False
    source_audio_volume: float = Field(default=0.25, ge=0, le=2)
    title: str = ""


class RenderRequest(BaseModel):
    cuts: List[Cut]
    credits: List[CreditLine] = Field(default_factory=list)
    credits_style: CreditsStyle = Field(default_factory=CreditsStyle)
    bgm: BgmSettings = Field(default_factory=BgmSettings)
    settings: RenderSettings = Field(default_factory=RenderSettings)


class CreditsImageRequest(BaseModel):
    credits: List[CreditLine] = Field(default_factory=list)
    style: CreditsStyle = Field(default_factory=CreditsStyle)
    aspect: Aspect = "16:9"
    resolution: Literal[720, 1080] = 1080
