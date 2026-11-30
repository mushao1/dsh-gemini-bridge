# DSH Gemini bridge

This local DSH bundle adds an on-demand `ask_gemini` agent tool and `/gemini QUESTION` command, using one explicitly paired Edge Gemini tab. Only the specific question is sent; chat history and attachments are not automatically forwarded. Gemini output is a reference, not verified truth.

## Install the DSH bundle

In DSH open **Plugins → Add plugin** and choose this project folder. Install or enable the `DSH Gemini 网页桥接` plugin. The plugin's Host listener binds only to `127.0.0.1:43180`.

## Install the Edge extension

1. In Edge, open `edge://extensions`.
2. Turn on **Developer mode** and choose **Load unpacked**.
3. Select the `edge` subfolder in this project.
4. Open Gemini normally in Edge and sign in yourself.
5. In DSH, run `/gemini-pair`; paste its temporary token in the extension popup while the Gemini tab is active, then press **Pair**.
6. Run `/gemini-on` to enable (pairing normally does this already). Ask the DSH Agent to consult Gemini, or run `/gemini your question` directly.
7. Run `/gemini-off` when you want to disable the integration. Re-pair with `/gemini-pair` after API disconnect or plugin restart.

## Privacy and limitations

- No cookies, Chrome account, passwords or browser profile are read. There is no automatic conversation forwarding.
- The random pairing token expires after ten minutes if unused, is invalidated by a new `/gemini-pair` or plugin unload, and is held in Edge session storage. `/gemini-off` stops new work and cancels any active request.
- Edge extension network requests target a fixed loopback URL with credentials omitted. Only one request is processed at a time.
- The extension refuses to overwrite a non-empty Gemini composer, limits prompts to 20,000 characters, waits at most 100 seconds for a response, and caps returned text at 50,000 characters.
- Google's Gemini DOM is not a stable public API. Adapter selectors are heuristic and have not been verified against your live signed-in tab; unsupported changes fail closed. Verify important claims independently.

See [Edge extension setup and API](edge/README.md).
