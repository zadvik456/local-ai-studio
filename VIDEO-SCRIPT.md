# Video pack: "Your Whole AI Studio on a USB Stick"

A complete plan for a video like **Tech Jarves — "Run AI Models (LLMs) from USB Drive | No Filter, Fully Offline💀"**
(`https://www.youtube.com/watch?v=8AtqQWORLvM`), but for **Uncensored AI Studio**.

That video works because it is a **real screen, a real voice, and a real mess**. Nothing in it is
generated. This pack keeps that style.

---

## 1. The plan

| Item | Choice |
| :--- | :--- |
| Length | 9 to 12 minutes. One take per section, cut the pauses. |
| Format | Screen recording + your voice. Face only in the first 10 seconds and at the end. |
| Resolution | 1920×1080, 30 fps. Record the browser at 100% zoom. |
| Audio | One USB or lavalier mic, 48 kHz. No music under speech. Quiet room. |
| Tone | Calm, dry, honest. You show what happens, good and bad. |
| Hook | 0:00–0:15: the USB stick in your hand, then the app answering in chat. |

**One rule:** if a step is slow, show it slow. A 40-second model load on screen is the proof that
the video is real. Do not speed it up. Do not fake it.

---

## 2. Title options

Use one. The first is closest to the reference video.

1. **Run a Full AI Studio from a USB Drive | No Install, No Filter, Fully Offline 💀**
2. **This USB Stick Runs Chat, Images, Video and Voice AI — No Internet**
3. **I Put a Whole Uncensored AI Studio on a USB Stick (It Works)**
4. **Offline AI Studio on a USB Drive — Chat, Image, Video, Voice, No Cloud**

**Thumbnail:** your hand holding the USB stick, the app screen behind it, and three big words:
`FULLY OFFLINE`. One red arrow. No AI art. Take the photo with your phone.
(A ready thumbnail is in `Videos/video stuff`: `thumbnail.png`.)

---

## 3. Shot list

Record these clips before you edit. Name the files `01-intro`, `02-boot`, and so on.

1. USB stick in hand, plugged into the laptop.
2. `linux.sh` (or `windows.bat`) double-clicked, terminal opens.
3. The browser opens on `http://localhost:1420`.
4. Model Manager: model list, import a model, the progress bar runs.
5. Text chat: a normal question, then DeepThink on, then Web search on.
6. Context bar above the chat, close-up.
7. Image generator: prompt, generate, result appears.
8. Video generator: short clip settings, generate.
9. TTS: type a sentence, play the voice.
10. Downloads popup with several files in it.
11. Settings → Backend Updates: check versions, install.
12. Unplug the network cable or turn off Wi-Fi, then use the app again.
13. Final: close the app, pull the stick, hold it to the camera.

---

## 4. Full script

Words in **bold** are on-screen text. Lines in *italics* are actions. Say the words out loud.

### 0:00 — Hook (15 s)

*Hand holds the USB stick. Cut to the chat answering.*

> This is a 128 GB USB stick. It has a full AI studio on it: chat, images, video, and voice.
> No install. No account. No internet.
>
> *Plug it in, double-click, and the app opens.*
>
> Let me show you what is on it.

**On screen:** `FULLY OFFLINE`

### 0:15 — What it is (50 s)

*Wide shot of the desk. The app is open.*

> This is Uncensored AI Studio. It is one folder. It has its own Node.js, its own GPU backends,
> and its own models. Nothing is added to your system.
>
> It runs four things:
> chat with GGUF language models, image generation with Stable Diffusion, video generation, and
> text to speech with voice cloning. There is also speech to text.
>
> The folder lives on this stick. Copy it to another computer, and it still works.

**On screen:** `Chat · Image · Video · Voice`

### 1:05 — Start it (60 s)

*Screen: file manager, the stick contents.*

> Three files matter. `linux.sh`, `windows.bat`, and `README.md`.
>
> *Double-click `linux.sh`. A terminal opens.*
>
> It finds your GPU, picks a backend, and starts a small local server. The first start is slower,
> because it checks the files.
>
> *The browser opens.*
>
> That is it. No installer, no admin password, nothing in your Start menu.

*Let the terminal text scroll on screen for a few seconds. Do not cut it all out.*

### 2:05 — Add a model (80 s)

*Screen: Model Manager.*

> The app starts empty. Models are big, so you add the ones you want.
>
> *Open Model Manager. Point at the list.*
>
> You can download from Hugging Face with a link, or import a file you already have.
>
> *Import a model. The progress bar shows the name, the percent, the MB copied and the speed.*
>
> This one is a few gigabytes, so it takes a minute. The bar is real. If it stops, the file is
> still there and you can try again.
>
> *The new model appears in the list.*
>
> When it finishes, the model shows up here with its size.

**On screen:** `Import shows real MB and speed`

### 3:25 — Chat (90 s)

*Screen: Text Chat, model loaded.*

> *Load a model and ask a normal question.*
>
> It answers on your own GPU. The speed depends on your card, not on a server.
>
> *Point at the bar above the chat.*
>
> This bar shows how full the context window is, as a percent and as tokens. When it gets close
> to 100 percent, the model starts to forget the start of the chat. Now you can see that coming.
>
> *Turn DeepThink on. Ask a question that needs a few steps.*
>
> DeepThink gives the model room to think before it writes. The switch shows on or off, so you
> always know what is set.
>
> *Turn Web search on. Ask about something recent.*
>
> Web search is the only part that uses the internet. It reads the page, then the model answers.
> Turn it off, and the app is fully offline again.

**On screen:** `1% · 0.1k / 8.2k` (use your real numbers)

### 4:55 — Images (70 s)

*Screen: Image generator.*

> *Type a prompt. Generate.*
>
> Same engine as the big tools: stable-diffusion.cpp. You pick the sampler, the steps, the size,
> and the seed. The image is saved with a JSON file that holds the prompt and the settings, so you
> can make it again.
>
> *Show the LoRA picker in Model Manager.*
>
> LoRAs go in the LoRA folder. Tick the ones you want, set a weight, and the app adds them to the
> prompt for you.

### 6:05 — Video (60 s)

*Screen: Video generator.*

> *Open the video tab. Set the prompt, the size, the frames and the FPS. Generate.*
>
> Video is the slow part. A short clip can take minutes. That is normal. The app shows the frame
> progress, so you know it is alive.
>
> *Let one clip finish. Play it once, full size.*

**On screen:** `Video takes minutes. That is normal.`

### 7:05 — Voice (60 s)

*Screen: TTS.*

> *Type a sentence. Pick a voice. Generate.*
>
> This runs audio.cpp with GGUF voices. Some voices can clone a sample you record, so it speaks in
> that voice.
>
> *Play the clip.*
>
> One warning: not every voice file on the internet works. Some are built wrong. The app now checks
> the file first and tells you in plain words when a voice cannot load, instead of a crash.

### 8:05 — Downloads and updates (50 s)

*Screen: Downloads popup.*

> Every download, from every tab, shows in one popup: the file name, the percent, the size, the
> speed and the time left. Close it and the download keeps going.
>
> *Open Settings → Backend Updates. Click check versions, then install.*
>
> The app downloads the official build for each engine, swaps it in, and keeps a backup. A running
> engine uses the old build until you restart it. If a project has no build for your system, it
> says so and nothing breaks.

### 8:55 — The offline proof (40 s)

*Screen: turn off Wi-Fi in the tray. Back to the app.*

> *Turn off Wi-Fi. Ask a question. Generate an image.*
>
> Still works. No error, no spinner that never ends. The only thing that stops is web search,
> because that is the one part that needs the internet.

**On screen:** `Wi-Fi: OFF`

### 9:35 — End (25 s)

*Close the app. Pull the stick. Hold it to the camera.*

> That is the whole studio, on one stick. Copy it, keep it, take it anywhere.
>
> The link and the commands are in the description. If a model does not load, read the message the
> app gives you. It now says what is wrong, not just "failed".
>
> *Beat.*
>
> Thanks for watching.

---

## 5. YouTube description (copy and paste)

```
A full AI studio on one USB stick. Chat, image, video and voice AI, all offline, no install.

In this video I start Uncensored AI Studio from a USB drive, add a model, talk to it,
generate an image and a video, make a voice clip, and then turn off Wi-Fi to prove it
still works.

Everything runs on your own computer. No account, no cloud, no subscription.

Chapters
0:00 USB stick, full AI studio
0:15 What is inside
1:05 Start it
2:05 Add a model
3:25 Chat, DeepThink and Web search
4:55 Image generation
6:05 Video generation
7:05 Text to speech
8:05 Downloads and backend updates
8:55 Offline proof
9:35 Wrap up

What you need
- A 64 GB or larger USB stick (models are big)
- A GPU helps a lot. CPU works, but it is slow.
- Windows 10/11, Linux or macOS on Apple Silicon

Source code and setup guide: https://github.com/zadvik456/local-ai-studio
git clone https://github.com/zadvik456/local-ai-studio.git

Note: some community model files are built wrong and cannot load. The app checks the file
and tells you. VibeVoice 1.5B Q4 (the "q4-ios" file) is one of them: use the Q8_0 package.

#LocalAI #OfflineAI #UncensoredAI #LLM #StableDiffusion #USB
```

**Tags (paste into the tag box, comma separated):**

```
local ai, offline ai, uncensored ai, run llm from usb, usb ai studio, stable diffusion offline,
llama.cpp, text to speech offline, ai without internet, private ai, ai on usb drive,
uncensored llm, local image generation, audio.cpp, gguf
```

**Pinned comment:** `Timestamps are in the description. If a model fails to load, tell me the exact
message and the file name, and I will check it.`

---

## 6. How to record it

1. **Screen:** OBS, 1080p30, "Display Capture", 6000 kbps. Hide your bookmarks bar and desktop
   icons. Close every other app. Use a clean browser profile with no extensions.
2. **Audio:** record voice in OBS at the same time as the screen. One mic, 10 cm away, gain set so
   the loudest word peaks at about −6 dB. No noise gate tricks; record in a quiet room.
3. **Cursor:** keep the system cursor. Do not add a fake highlight. Slow mouse moves look human.
   Fast, perfect moves look scripted.
4. **Pauses:** leave one second of silence after each click. It gives you room to cut.
5. **Two passes:** first record the screen and do the steps for real, and note the timings. Then
   record the voice while you watch the clip. This keeps the words matched to what is on screen.
6. **Cuts:** cut dead air and mistakes only. Keep the loading bars.

---

## 7. How to make it not look AI-made

This is the part most people get wrong. AI-made videos have a look: smooth synthetic voice,
perfect pacing, generic words, no mistakes, and stock footage. Fix it with facts.

**Voice**
- Use your own voice. Never a text-to-speech reader for the main narration. Viewers hear it in
  three seconds.
- Keep your normal accent and your normal speed. Do not read like an advert.
- Say "um" once or twice and leave it in. It is proof of a human.

**Picture**
- Show your real desktop: real clock, real file names, real GPU name, real numbers.
- Let one thing go wrong on camera, then fix it. That single moment does more for trust than ten
  perfect edits.
- No AI-generated thumbnails, no AI b-roll, no stock footage of "hackers".
- Keep the browser at 100% zoom. Text must be readable at 1080p.

**Words**
- Use exact numbers: "3.2 GB", "42 seconds", "8.2k tokens". AI scripts stay vague.
- Name the thing you see: "the bar says 37 percent". Do not say "lightning fast".
- Say what does not work. One honest limit beats ten claims.
- Do not use the words "revolutionary", "game-changing", "unleash", "seamless".

**Edit**
- Cut on the click, not on a beat. No whoosh sounds, no zoom punch-ins every 2 seconds.
- Captions: type them yourself or fix the auto ones. Auto captions that mangle model names look
  cheap.
- Music: none under speech. If you want some, use one quiet track at −28 dB in the intro and outro
  only.
- One font, one colour for on-screen text.

**Facts you can show on camera**
- The real model file name and size in Model Manager.
- The real token bar after a long chat.
- The real `nvidia-smi` or task manager, so the GPU use is visible.
- Wi-Fi turned off, then the app still answering.

---

## 8. Editing recipe (30 minutes)

1. Put the clips in order. Cut everything before the first useful frame.
2. Cut every pause longer than 1.2 seconds, except the model loads you want to keep.
3. Add the on-screen text from this script. Same place on screen every time.
4. Add the chapters at the times in section 5.
5. Watch it once at 2× speed with no sound. If a section is boring, cut it.
6. Watch it once at normal speed with sound. Fix any word you cannot hear clearly.
7. Export at 1080p30, H.264, 12 Mbps. Upload.
