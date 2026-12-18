import { useEffect, useMemo, useRef, useState } from 'react'
import * as api from './api'
import Preview, { recordingSupported, type PreviewHandle } from './Preview'
import { useAppMode } from './mode'
import { clientAutoCut, loadLocalFile, releaseLocal } from './clientMedia'
import { VARIETY_PRESET, creditsToText, parseCreditsText } from './clientGraphics'
import type {
  Aspect, BgmSettings, CreditKind, CreditLine, CreditsStyle, Cut, JobStatus, MediaItem, Pacing, RenderSettings,
} from './types'

const PACING_LABELS: Record<Pacing, string> = {
  fast: 'テンポ速め',
  standard: 'バラエティ標準',
  emotional: 'しっとり感動',
}

const KIND_LABELS: Record<CreditKind, string> = {
  section: 'セクション見出し [ ]',
  role: '役職＋名前 〈 〉',
  names: '名前（右寄せ）',
  text: 'テキスト（中央）',
  divider: '区切り線',
  spacer: '空白',
}

const emptyLine = (kind: CreditKind): CreditLine => ({ kind, text: '', role: '', names: kind === 'role' || kind === 'names' ? [''] : [] })

function fmtDur(s: number) {
  return `${s.toFixed(1)}秒`
}

export default function App() {
  const [videos, setVideos] = useState<MediaItem[]>([])
  const [bgmItem, setBgmItem] = useState<MediaItem | null>(null)
  const [bgm, setBgm] = useState<BgmSettings>({ bgm_id: null, start: 0, volume: 1, fade_in: 0.5, fade_out: 2.5 })
  const [ytVideoUrl, setYtVideoUrl] = useState('')
  const [ytBgmUrl, setYtBgmUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [pacing, setPacing] = useState<Pacing>('standard')
  const [targetMode, setTargetMode] = useState<'bgm' | 'manual'>('bgm')
  const [manualTarget, setManualTarget] = useState(30)
  const [cuts, setCuts] = useState<Cut[]>([])
  const [cutInfo, setCutInfo] = useState<string>('')

  const [credits, setCredits] = useState<CreditLine[]>([])
  const [creditMode, setCreditMode] = useState<'structured' | 'raw'>('structured')
  const [rawText, setRawText] = useState('')
  const [style, setStyle] = useState<CreditsStyle>({
    font_size: 40,
    text_color: '#ffffff',
    outline_color: '#0a1230',
    section_color: '#ffe08a',
    divider_color: '#e8c060',
    scroll_mode: 'fit',
    scroll_speed: 90,
    font: 'gothic',
  })
  const [settings, setSettings] = useState<RenderSettings>({
    aspect: '16:9',
    resolution: 1080,
    fps: 30,
    duration: null,
    crossfade: 0,
    keep_source_audio: false,
    source_audio_volume: 0.25,
    title: '',
  })
  const [durationMode, setDurationMode] = useState<'auto' | 'manual'>('auto')
  const [manualDuration, setManualDuration] = useState(30)

  const [job, setJob] = useState<JobStatus | null>(null)
  const pollRef = useRef<number | null>(null)
  const mode = useAppMode()
  const standalone = mode === 'standalone'
  const previewRef = useRef<PreviewHandle>(null)
  const [recSupported, setRecSupported] = useState(false)
  const [recording, setRecording] = useState(false)
  const [recProgress, setRecProgress] = useState(0)
  const [recUrl, setRecUrl] = useState<string | null>(null)
  const [recExt, setRecExt] = useState('webm')
  useEffect(() => setRecSupported(recordingSupported()), [])
  const videoInput = useRef<HTMLInputElement>(null)
  const audioInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const localPreset = () => {
      setCredits(parseCreditsText(VARIETY_PRESET))
      setRawText(VARIETY_PRESET)
    }
    if (mode === 'detecting') return
    if (standalone) {
      localPreset()
      return
    }
    api
      .creditsPreset()
      .then((p) => {
        setCredits(p.lines)
        setRawText(p.text)
      })
      .catch(localPreset)
  }, [mode, standalone])

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const addVideoFiles = (files: FileList | null) =>
    run(standalone ? '動画を読み込み中…' : '動画をアップロード中…', async () => {
      if (!files) return
      for (const f of Array.from(files)) {
        const m = standalone ? await loadLocalFile(f, 'video') : await api.uploadMedia(f, 'video')
        setVideos((v) => [...v, m])
      }
    })

  const addYoutubeVideo = () =>
    run('YouTubeから動画を取得中…（数十秒かかることがあります）', async () => {
      const m = await api.youtubeMedia(ytVideoUrl, 'video')
      setVideos((v) => [...v, m])
      setYtVideoUrl('')
    })

  const removeVideo = (id: string) => {
    setVideos((v) => v.filter((x) => x.id !== id))
    setCuts((c) => c.filter((x) => x.video_id !== id))
    if (standalone) releaseLocal(videos.find((x) => x.id === id) ?? null)
    else api.deleteMedia(id).catch(() => undefined)
  }

  const setBgmFrom = (m: MediaItem) => {
    setBgmItem(m)
    setBgm((b) => ({ ...b, bgm_id: m.id, start: 0 }))
  }

  const addAudioFile = (files: FileList | null) =>
    run(standalone ? 'BGMを読み込み中…' : 'BGMをアップロード中…', async () => {
      if (!files || !files[0]) return
      setBgmFrom(standalone ? await loadLocalFile(files[0], 'audio') : await api.uploadMedia(files[0], 'audio'))
    })

  const addYoutubeBgm = () =>
    run('YouTubeから音源を取得中…', async () => {
      setBgmFrom(await api.youtubeMedia(ytBgmUrl, 'audio'))
      setYtBgmUrl('')
    })

  const cutsTotal = useMemo(() => cuts.reduce((a, c) => a + c.duration, 0), [cuts])

  const generateCuts = () =>
    run('AI自動カット構成中…（シーン・動きを解析しています）', async () => {
      const target = targetMode === 'manual' ? manualTarget : null
      if (standalone) {
        let tgt = target ?? 30
        if (target === null && bgmItem) tgt = Math.max(3, bgmItem.duration - bgm.start)
        const r = await clientAutoCut(videos, tgt, pacing, Math.floor(Math.random() * 1e9), (m) => setBusy(m))
        setCuts(r.cuts)
        setCutInfo(
          `${r.cuts.length}カット / 合計 ${r.total_duration.toFixed(1)}秒（目標 ${r.target_duration.toFixed(1)}秒）` +
            ` ・ 検出シーン切替 ${r.scenes}箇所 ・ ブラウザ内自動編集`,
        )
        return
      }
      const r = await api.autoCut({
        video_ids: videos.map((v) => v.id),
        pacing,
        target_duration: target,
        bgm_id: targetMode === 'bgm' && bgmItem ? bgmItem.id : null,
        bgm_start: bgm.start,
        seed: Math.floor(Math.random() * 1e9),
      })
      setCuts(r.cuts)
      const scenes = r.analysis.reduce((a, x) => a + x.scene_changes.length, 0)
      setCutInfo(
        `${r.cuts.length}カット / 合計 ${r.total_duration.toFixed(1)}秒（目標 ${r.target_duration.toFixed(1)}秒）` +
          ` ・ 検出シーン切替 ${scenes}箇所` +
          (r.bpm ? ` ・ BGMテンポ 約${r.bpm}BPM` : '') +
          ` ・ ${r.method === 'llm' ? 'LLM補助プラン' : '自動編集アルゴリズム'}`,
      )
    })

  const updateCut = (i: number, patch: Partial<Cut>) =>
    setCuts((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const moveCut = (i: number, dir: -1 | 1) =>
    setCuts((c) => {
      const j = i + dir
      if (j < 0 || j >= c.length) return c
      const n = [...c]
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })

  const updateCredit = (i: number, patch: Partial<CreditLine>) =>
    setCredits((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const moveCredit = (i: number, dir: -1 | 1) =>
    setCredits((c) => {
      const j = i + dir
      if (j < 0 || j >= c.length) return c
      const n = [...c]
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })

  const switchCreditMode = async (mode: 'structured' | 'raw') => {
    if (mode === creditMode) return
    try {
      if (mode === 'raw') setRawText(standalone ? creditsToText(credits) : await api.creditsToText(credits))
      else setCredits(standalone ? parseCreditsText(rawText) : await api.parseCredits(rawText))
      setCreditMode(mode)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const applyRaw = () =>
    run('テキストを反映中…', async () => {
      setCredits(standalone ? parseCreditsText(rawText) : await api.parseCredits(rawText))
    })

  const loadPreset = () =>
    run('プリセット読込中…', async () => {
      if (standalone) {
        setCredits(parseCreditsText(VARIETY_PRESET))
        setRawText(VARIETY_PRESET)
        return
      }
      const p = await api.creditsPreset().catch(() => ({ text: VARIETY_PRESET, lines: parseCreditsText(VARIETY_PRESET) }))
      setCredits(p.lines)
      setRawText(p.text)
    })

  const previewDuration = durationMode === 'manual' ? manualDuration : null

  const recordWebm = () =>
    run('録画の準備中…', async () => {
      if (creditMode === 'raw') setCredits(parseCreditsText(rawText))
      if (recUrl) URL.revokeObjectURL(recUrl)
      setRecUrl(null)
      setRecording(true)
      setRecProgress(0)
      setBusy('録画中… プレビューを最後まで再生します（この画面を表示したままお待ちください）')
      try {
        const blob = await previewRef.current!.record((p) => setRecProgress(p))
        setRecExt(blob.type.includes('mp4') ? 'mp4' : 'webm')
        setRecUrl(URL.createObjectURL(blob))
      } finally {
        setRecording(false)
      }
    })

  const renderNow = () =>
    run('レンダリング開始…', async () => {
      let lines = credits
      if (creditMode === 'raw') {
        lines = await api.parseCredits(rawText)
        setCredits(lines)
      }
      const r = await api.startRender({
        cuts,
        credits: lines,
        credits_style: style,
        bgm,
        settings: { ...settings, duration: durationMode === 'manual' ? manualDuration : null },
      })
      setJob({ id: r.job_id, status: 'queued', progress: 0, message: '待機中' })
      if (pollRef.current) window.clearInterval(pollRef.current)
      pollRef.current = window.setInterval(async () => {
        try {
          const s = await api.jobStatus(r.job_id)
          setJob(s)
          if (s.status === 'done' || s.status === 'error') {
            if (pollRef.current) window.clearInterval(pollRef.current)
            pollRef.current = null
          }
        } catch {
          /* retry */
        }
      }, 800)
    })

  const videoName = (id: string) => videos.find((v) => v.id === id)?.name ?? id

  return (
    <div className="app">
      <header className="header">
        <div className="logo-ring" />
        <div>
          <h1>番組のエンディングジェネレータ</h1>
          <p>複数の動画をAIが自動でカット構成し、金色の丸枠＋スクロールスタッフロールのエンディングを作成します</p>
        </div>
      </header>

      {standalone && (
        <div className="mode-note">
          <strong>ブラウザ単体モード</strong>：動画・BGMの読み込み、自動カット構成、プレビューはこの端末のブラウザ内だけで動作します。
          YouTube URLの読み込みとサーバーでのMP4書き出しは、バックエンドを起動したローカル環境／Dockerでのみ利用できます。
        </div>
      )}

      {(busy || error) && (
        <div className={`banner ${error ? 'error' : ''}`}>
          {error ? `エラー: ${error}` : busy}
          {error && (
            <button className="btn small" onClick={() => setError(null)}>
              閉じる
            </button>
          )}
        </div>
      )}

      <main className="layout">
        <section className="panel preview-panel">
          <h2>プレビュー</h2>
          <Preview
            ref={previewRef}
            standalone={standalone}
            videos={videos}
            cuts={cuts}
            credits={credits}
            style={style}
            aspect={settings.aspect}
            resolution={settings.resolution}
            duration={previewDuration}
            bgm={bgmItem}
            bgmStart={bgm.start}
            bgmVolume={bgm.volume}
          />
          <div className="row">
            <label>
              画角
              <select
                value={settings.aspect}
                onChange={(e) => setSettings({ ...settings, aspect: e.target.value as Aspect })}
              >
                <option value="16:9">16:9（HD）</option>
                <option value="4:3">4:3（クラシック）</option>
              </select>
            </label>
            <label>
              解像度
              <select
                value={settings.resolution}
                onChange={(e) => setSettings({ ...settings, resolution: Number(e.target.value) as 720 | 1080 })}
              >
                <option value={1080}>1080p</option>
                <option value={720}>720p</option>
              </select>
            </label>
            <label>
              尺
              <select value={durationMode} onChange={(e) => setDurationMode(e.target.value as 'auto' | 'manual')}>
                <option value="auto">自動（BGMの長さ／カット合計）</option>
                <option value="manual">秒数を指定</option>
              </select>
            </label>
            {durationMode === 'manual' && (
              <label>
                秒
                <input
                  type="number"
                  min={1}
                  step={0.5}
                  value={manualDuration}
                  onChange={(e) => setManualDuration(Number(e.target.value))}
                />
              </label>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={settings.keep_source_audio}
                onChange={(e) => setSettings({ ...settings, keep_source_audio: e.target.checked })}
              />
              元動画の音声も混ぜる
            </label>
          </div>
          <div className="render-box">
            {standalone ? (
              <>
                <button
                  className="btn gold big"
                  disabled={!recSupported || recording || !!busy}
                  onClick={recordWebm}
                >
                  ● {recExt === 'mp4' ? 'MP4' : 'WebM'}で録画して保存
                </button>
                {!recSupported && (
                  <div className="muted">
                    このブラウザは録画（MediaRecorder）に対応していないため、書き出しはできません。プレビュー再生でお楽しみください。
                  </div>
                )}
                <div className="muted">
                  MP4の高画質書き出し（サーバーレンダリング）は、バックエンドを起動したローカル環境／Dockerで利用できます。
                  {recSupported && 'ブラウザ録画はプレビューを実時間で再生しながら記録するため、再生時間と同じだけかかります。'}
                </div>
                {recording && (
                  <div className="job">
                    <div className="progress">
                      <div className="progress-bar" style={{ width: `${Math.round(recProgress * 100)}%` }} />
                    </div>
                    <div className="job-msg">録画中 {Math.round(recProgress * 100)}%</div>
                  </div>
                )}
                {recUrl && !recording && (
                  <div className="job">
                    <video className="result-video" src={recUrl} controls playsInline />
                    <a className="btn primary" href={recUrl} download={`ending.${recExt}`}>
                      ⬇ ending.{recExt} を保存
                    </a>
                    <div className="muted">iPhone で保存できない場合は、動画を長押しして「ビデオを保存」を選んでください。</div>
                  </div>
                )}
              </>
            ) : (
            <button className="btn gold big" disabled={cuts.length === 0 || !!busy || job?.status === 'running' || mode === 'detecting'} onClick={renderNow}>
              ● MP4を書き出す
            </button>
            )}
            {job && (
              <div className="job">
                <div className="progress">
                  <div className="progress-bar" style={{ width: `${Math.round(job.progress * 100)}%` }} />
                </div>
                <div className="job-msg">
                  {job.status === 'error' ? `失敗: ${job.message}` : `${job.message} ${Math.round(job.progress * 100)}%`}
                </div>
                {job.status === 'done' && (
                  <>
                    <video className="result-video" src={`/api/jobs/${job.id}/download`} controls playsInline />
                    <a className="btn primary" href={`/api/jobs/${job.id}/download`} download="ending.mp4">
                      ⬇ ending.mp4 をダウンロード
                    </a>
                  </>
                )}
              </div>
            )}
          </div>
        </section>

        <div className="side">
          <section className="panel">
            <h2>
              <span className="step">1</span>動画素材（複数OK）
            </h2>
            <div
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                addVideoFiles(e.dataTransfer.files)
              }}
              onClick={() => videoInput.current?.click()}
            >
              動画ファイルをドロップ、またはクリックして選択（MP4 / MOV / WebM など）
              <input
                ref={videoInput}
                type="file"
                accept="video/*"
                multiple
                hidden
                onChange={(e) => {
                  addVideoFiles(e.target.files)
                  e.target.value = ''
                }}
              />
            </div>
            <div className="row">
              <input
                className="grow"
                placeholder={standalone ? 'YouTube URL（バックエンド起動時のみ）' : 'YouTube の URL を入力'}
                disabled={standalone}
                value={ytVideoUrl}
                onChange={(e) => setYtVideoUrl(e.target.value)}
              />
              <button className="btn" disabled={!ytVideoUrl || !!busy || standalone} onClick={addYoutubeVideo}>
                URLから追加
              </button>
            </div>
            {standalone && <div className="muted">YouTube URLからの動画の読み込みは、バックエンドを起動したローカル環境／Dockerでのみ利用できます。動画ファイルを選択してください。</div>}
            <ul className="media-list">
              {videos.map((v, i) => (
                <li key={v.id}>
                  {v.thumbnail ? <img src={v.thumbnail} alt="" /> : <div className="thumb-ph" />}
                  <div className="grow">
                    <div className="media-name">
                      {i + 1}. {v.name}
                    </div>
                    <div className="muted">
                      {fmtDur(v.duration)} ・ {v.width}x{v.height} ・ {v.source === 'youtube' ? 'YouTube' : v.source === 'local' ? '端末内ファイル' : 'アップロード'}
                    </div>
                  </div>
                  <button className="btn small danger" onClick={() => removeVideo(v.id)}>
                    削除
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel">
            <h2>
              <span className="step">2</span>BGM（曲）
            </h2>
            <div className="row">
              <button className="btn" onClick={() => audioInput.current?.click()}>
                音声ファイルを選択
              </button>
              <input
                ref={audioInput}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
                hidden
                onChange={(e) => {
                  addAudioFile(e.target.files)
                  e.target.value = ''
                }}
              />
              <input
                className="grow"
                placeholder={standalone ? 'YouTube URL（バックエンド起動時のみ）' : 'YouTube の URL（音源を抽出）'}
                disabled={standalone}
                value={ytBgmUrl}
                onChange={(e) => setYtBgmUrl(e.target.value)}
              />
              <button className="btn" disabled={!ytBgmUrl || !!busy || standalone} onClick={addYoutubeBgm}>
                URLから取得
              </button>
            </div>
            {standalone && <div className="muted">YouTube URLからの音源の読み込みは、バックエンドを起動したローカル環境／Dockerでのみ利用できます。音声ファイルを選択してください。</div>}
            {bgmItem && (
              <div className="bgm-info">
                <div className="media-name">♪ {bgmItem.name}</div>
                <div className="muted">{fmtDur(bgmItem.duration)}</div>
                <audio src={bgmItem.url} controls />
                <div className="grid4">
                  <label>
                    開始位置（秒）
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={bgm.start}
                      onChange={(e) => setBgm({ ...bgm, start: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    音量 {Math.round(bgm.volume * 100)}%
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={bgm.volume}
                      onChange={(e) => setBgm({ ...bgm, volume: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    フェードイン（秒）
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={bgm.fade_in}
                      onChange={(e) => setBgm({ ...bgm, fade_in: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    フェードアウト（秒）
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={bgm.fade_out}
                      onChange={(e) => setBgm({ ...bgm, fade_out: Number(e.target.value) })}
                    />
                  </label>
                </div>
                <button
                  className="btn small"
                  onClick={() => {
                    setBgmItem(null)
                    setBgm({ ...bgm, bgm_id: null })
                  }}
                >
                  BGMを外す
                </button>
              </div>
            )}
          </section>

          <section className="panel">
            <h2>
              <span className="step">3</span>AI自動カット構成
            </h2>
            <div className="row">
              {(Object.keys(PACING_LABELS) as Pacing[]).map((p) => (
                <button key={p} className={`btn chip ${pacing === p ? 'active' : ''}`} onClick={() => setPacing(p)}>
                  {PACING_LABELS[p]}
                </button>
              ))}
            </div>
            <div className="row">
              <label>
                目標の長さ
                <select value={targetMode} onChange={(e) => setTargetMode(e.target.value as 'bgm' | 'manual')}>
                  <option value="bgm">BGMの長さに合わせる（BGMなしは30秒）</option>
                  <option value="manual">秒数を指定</option>
                </select>
              </label>
              {targetMode === 'manual' && (
                <label>
                  秒
                  <input type="number" min={2} value={manualTarget} onChange={(e) => setManualTarget(Number(e.target.value))} />
                </label>
              )}
              <button className="btn gold" disabled={videos.length === 0 || !!busy} onClick={generateCuts}>
                {cuts.length ? '↻ 再構成する' : '✦ 自動カット構成する'}
              </button>
            </div>
            {cutInfo && <div className="muted">{cutInfo}</div>}
            {cuts.length > 0 && (
              <table className="cuts">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>動画</th>
                    <th>開始(秒)</th>
                    <th>長さ(秒)</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {cuts.map((c, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td>
                        <select value={c.video_id} onChange={(e) => updateCut(i, { video_id: e.target.value })}>
                          {videos.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name}
                            </option>
                          ))}
                          {!videos.find((v) => v.id === c.video_id) && <option value={c.video_id}>{videoName(c.video_id)}</option>}
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={c.start}
                          onChange={(e) => updateCut(i, { start: Number(e.target.value) })}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          min={0.2}
                          step={0.1}
                          value={c.duration}
                          onChange={(e) => updateCut(i, { duration: Number(e.target.value) })}
                        />
                      </td>
                      <td className="nowrap">
                        <button className="btn small" onClick={() => moveCut(i, -1)}>
                          ↑
                        </button>
                        <button className="btn small" onClick={() => moveCut(i, 1)}>
                          ↓
                        </button>
                        <button className="btn small danger" onClick={() => setCuts(cuts.filter((_, j) => j !== i))}>
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>
                      合計 {cutsTotal.toFixed(1)}秒{' '}
                      <button
                        className="btn small"
                        onClick={() =>
                          setCuts([...cuts, { video_id: videos[0]?.id ?? '', start: 0, duration: 3 }])
                        }
                        disabled={videos.length === 0}
                      >
                        ＋カットを追加
                      </button>
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </section>

          <section className="panel">
            <h2>
              <span className="step">4</span>スタッフロール
            </h2>
            <div className="row">
              <button className={`btn chip ${creditMode === 'structured' ? 'active' : ''}`} onClick={() => switchCreditMode('structured')}>
                編集モード
              </button>
              <button className={`btn chip ${creditMode === 'raw' ? 'active' : ''}`} onClick={() => switchCreditMode('raw')}>
                テキストモード
              </button>
              <button className="btn" onClick={loadPreset}>
                バラエティ番組プリセット
              </button>
            </div>
            {creditMode === 'raw' ? (
              <div>
                <textarea
                  className="raw"
                  rows={14}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  onBlur={applyRaw}
                />
                <div className="muted">
                  記法: [セクション] ／ 〈役職〉 名前（続く字下げ行は同じ役職の名前）／ 字下げした名前は右寄せ ／ ------ は区切り線 ／
                  空行は空白 ／ その他は中央寄せテキスト
                </div>
                <button className="btn" onClick={applyRaw}>
                  プレビューに反映
                </button>
              </div>
            ) : (
              <div className="credits-editor">
                {credits.map((c, i) => (
                  <div className="credit-row" key={i}>
                    <select
                      value={c.kind}
                      onChange={(e) => {
                        const kind = e.target.value as CreditKind
                        updateCredit(i, { kind, names: c.names.length ? c.names : [''] })
                      }}
                    >
                      {(Object.keys(KIND_LABELS) as CreditKind[]).map((k) => (
                        <option key={k} value={k}>
                          {KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                    <div className="grow">
                      {c.kind === 'section' && (
                        <input className="full" value={c.text} placeholder="例: おだいばZ会" onChange={(e) => updateCredit(i, { text: e.target.value })} />
                      )}
                      {c.kind === 'text' && (
                        <input className="full" value={c.text} onChange={(e) => updateCredit(i, { text: e.target.value })} />
                      )}
                      {(c.kind === 'role' || c.kind === 'names') && (
                        <div className="role-edit">
                          {c.kind === 'role' && (
                            <input
                              className="role-input"
                              value={c.role}
                              placeholder="役職 例: 出演"
                              onChange={(e) => updateCredit(i, { role: e.target.value })}
                            />
                          )}
                          <textarea
                            rows={Math.max(1, c.names.length)}
                            value={c.names.join('\n')}
                            placeholder="名前（1行に1人）"
                            onChange={(e) => updateCredit(i, { names: e.target.value.split('\n') })}
                          />
                        </div>
                      )}
                    </div>
                    <div className="nowrap">
                      <button className="btn small" onClick={() => moveCredit(i, -1)}>
                        ↑
                      </button>
                      <button className="btn small" onClick={() => moveCredit(i, 1)}>
                        ↓
                      </button>
                      <button className="btn small danger" onClick={() => setCredits(credits.filter((_, j) => j !== i))}>
                        ×
                      </button>
                    </div>
                  </div>
                ))}
                <div className="row">
                  {(Object.keys(KIND_LABELS) as CreditKind[]).map((k) => (
                    <button key={k} className="btn small" onClick={() => setCredits([...credits, emptyLine(k)])}>
                      ＋{KIND_LABELS[k]}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid4">
              <label>
                文字サイズ {style.font_size}
                <input
                  type="range"
                  min={18}
                  max={90}
                  value={style.font_size}
                  onChange={(e) => setStyle({ ...style, font_size: Number(e.target.value) })}
                />
              </label>
              <label>
                フォント
                <select value={style.font} onChange={(e) => setStyle({ ...style, font: e.target.value as CreditsStyle['font'] })}>
                  <option value="gothic">ゴシック体</option>
                  <option value="mincho">明朝体</option>
                  <option value="dot">ドット風</option>
                </select>
              </label>
              <label>
                スクロール
                <select
                  value={style.scroll_mode}
                  onChange={(e) => setStyle({ ...style, scroll_mode: e.target.value as 'fit' | 'speed' })}
                >
                  <option value="fit">動画の長さに自動フィット</option>
                  <option value="speed">速度を指定</option>
                </select>
              </label>
              {style.scroll_mode === 'speed' && (
                <label>
                  速度 {style.scroll_speed}px/秒
                  <input
                    type="range"
                    min={20}
                    max={300}
                    value={style.scroll_speed}
                    onChange={(e) => setStyle({ ...style, scroll_speed: Number(e.target.value) })}
                  />
                </label>
              )}
              <label>
                文字色
                <input type="color" value={style.text_color} onChange={(e) => setStyle({ ...style, text_color: e.target.value })} />
              </label>
              <label>
                縁取り色
                <input type="color" value={style.outline_color} onChange={(e) => setStyle({ ...style, outline_color: e.target.value })} />
              </label>
              <label>
                見出し色
                <input type="color" value={style.section_color} onChange={(e) => setStyle({ ...style, section_color: e.target.value })} />
              </label>
              <label>
                区切り線の色
                <input type="color" value={style.divider_color} onChange={(e) => setStyle({ ...style, divider_color: e.target.value })} />
              </label>
            </div>
          </section>
        </div>
      </main>
      <footer className="footer">YouTubeの動画・音源は、権利をお持ちのもの、または利用が許可されているもののみご利用ください。</footer>
    </div>
  )
}
