# AI call bridge

Puts the AI agent's calls on our own line (the Tata numbers, through SkyCRM). It runs on the same
server as the browser-phone gateway (`infra/sip-gateway`) as a separate program (Asterisk) and
never touches Kamailio, rtpengine, coturn, nginx or the tunnel.

```
SamvadX ──"call this number"──▶ AI service ──SIP call──▶ bridge (leaves it ringing)
                                                            │ "dial now?"
   borrower ◀── SkyCRM ◀── predictive call ◀── SamvadX ◀────┘
       └─ picks up ─▶ SkyCRM rings extension 8612 ─▶ bridge joins the two ─▶ the AI greets
```

SkyCRM rings the AI's extension only after the borrower picks up, so the AI never talks to a
ringing phone. One AI call per line at a time, with a one-minute gap on that line; several lines
run at once (below). If nobody picks up in 45 s, the AI's
side leaves, the borrower's phone stops ringing and the extension leaves the queue.

SamvadX decides every call (`/api/ai-agent/bridge`, `src/lib/ai-agent/bridge.server.ts`): only an AI
call it started itself, only pilot numbers, do-not-call, calling hours, pause, a free line. It
refuses while the extension belongs to a person or the queue to a team.

## Going live (after 20:00 IST)

1. **Queue**: Superadmin → Axiotta → Calling: clear queue 3106 from team UNI PC 2. Its Productive
   Dial then calls one borrower at a time.
2. **Database**: apply `src/supabase/migrations/20261207_ai_calls.sql`.
3. **Railway variables**: the `SARVAM_*` values, `AI_BRIDGE_EXTENSION=8612`, `AI_BRIDGE_QUEUE=3106`
   and `AI_BRIDGE_SECRET` (make one with `openssl rand -hex 32`). Then deploy SamvadX.
4. **Server**: copy this folder to the gateway server and run:
   ```bash
   sudo cp bridge.env.example /etc/samvadx-ai-bridge.env && sudo chmod 600 /etc/samvadx-ai-bridge.env
   sudo nano /etc/samvadx-ai-bridge.env
   sudo ./install.sh
   ```
   Fill in `AI_EXTENSION_PASSWORD` (the extensions' SIP password) and the same `AI_BRIDGE_SECRET`.
   It must end with `registered: OK`. If the server has a DigitalOcean cloud firewall, also open
   UDP 5070 (from the two addresses in `VENDOR_SIP_IPS`) and UDP 31000–31199 there.
   Check agents' browser phones still register (`sudo systemctl status kamailio coturn`).
5. **AI service console** → Custom SIP, outbound: provider Other (or Tata Tele Services), carrier SIP address
   `168.144.28.194`, port `5070`, UDP, authentication by IP allowlist, one of Axiotta's numbers.
   It can't be edited afterwards, only deleted and made again. Put its connection id and number in
   `SARVAM_CONNECTION_ID` / `SARVAM_AGENT_NUMBER`, and publish the agent.
6. **Test call**: before 20:00 the next day, Superadmin → AI Calls (pilot), to your own phone.

Undo: `sudo ./install.sh remove`, unset `AI_BRIDGE_*`, give queue 3106 back to UNI PC 2.

## Several AI lines (2026-12-22)

User's choice: four lines, 8612/3106, 8625/3108, 8626/3109, 8627/3110 (extensions no person holds,
queues no team holds). Each line is one extension the bridge signs in as and one queue of its own, so
a borrower who picks up rings only the extension of the line whose AI call is waiting for them
(SkyCRM rings `<extension>@from-skycrm`, checked on 2026-12-22). An AI call takes the first line
with no call on it and none in the last minute, and names it to SamvadX, which dials the borrower
into that line's queue and records the line on the call (`ai_calls.bridge_line`).

Going live, after 20:00 with no AI call running:

1. Database: `src/supabase/migrations/20261222_ai_call_lines.sql`.
2. On the Mac, after 8 pm with no AI call running:
   `infra/ai-bridge/send-to-server.sh --lines "8612 8625 8626 8627"`. Nothing is asked (every
   extension uses 8612's SIP password). It must end with every extension `registered: OK`.
3. Only then, Railway: `AI_BRIDGE_LINES=8612:3106,8625:3108,8626:3109,8627:3110`, and drop the
   database trigger `ai_queue_one_calling_guard`. Never set Railway first: on 2026-12-22 it listed
   four lines while the gateway had one, and 11 accounts were started but never rung.
4. Test with two or more calls at once to pilot numbers (Superadmin → AI Calls, or a test portfolio).

Not proven until then: that SkyCRM has queues 3108–3110 and has 8625–8627 set up for browsers
(WebRTC) like 8612; how many calls at once the AI service allows.

**A restart frees the lines (2026-12-22).** Each time Asterisk starts it sends SamvadX
`event=restarted`; SamvadX closes every AI call the bridge still held, ends the borrower's side with
SkyCRM if it is up, and frees those lines. Before this, a restart mid-call held that line for ten
minutes and SamvadX refused every dial meanwhile.

To go back to one line: unset `AI_BRIDGE_LINES` and run `--lines "8612"`.

## Live sound (2026-12-18)

While a call is joined, `MixMonitor` writes three files in `/run/samvadx-ai` (both voices, the AI, the
borrower) and `samvadx-ai-audio` sends what is new to SamvadX once a second, then deletes them. It
never touches the call: if sending fails, only listening stops. Check with
`ls /run/samvadx-ai` (three files during a call, empty between calls). To update the server, run
`send-to-server.sh --update` with no AI call going on (it restarts Asterisk, not the agents' phones).

## If the test call fails

`sudo tail -f /var/log/asterisk/messages` during the call, then:

| What you see                                 | Meaning                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| nothing at all                               | the AI service's call never reached us: address, port 5070 or the cloud firewall |
| `SamvadX said refused …`                     | the reason follows; the AI Calls list shows it too                               |
| `borrower did not pick up` although they did | SkyCRM did not ring 8612: queue login or registration                            |
| `that is not the borrower`                   | SkyCRM shows a caller number we don't expect: check `OWN_NUMBER_PREFIX`          |
| joined, but no sound                         | audio: the RTP ports, or 8612 not set up as a browser (WebRTC) extension         |

## Not proven until the first real call

- How long the AI service lets our side ring. If it gives up before 45 s, lower `RING_SECONDS`.
- SkyCRM accepting this bridge as a WebRTC softphone on 8612 (tested only against a stand-in).
- The AI service's audio format (we accept G.711 A-law and µ-law).

Handing a live call to a person is not built yet. Plan: SkyCRM's `call_transfer` from 8612 to a free
agent's extension. Until then keep "a person is available" off.

## Listening before the AI joins (2026-12-24)

The AI service charges a whole minute once its call is answered, so ending a voicemail sooner saves
nothing. With `LISTEN_FIRST` in `/etc/samvadx-ai-bridge.env` set to `all` (or to test numbers), a
Productive Dial borrower's side is answered first, while the AI's call keeps ringing:

- a short "hello" (about 1.5 s) or 2 s of silence: the AI joins;
- 1.5 s of unbroken speech: SamvadX (`/api/ai-agent/heard`) reads the first 3-4 s of words. Only a
  recorded message (`isRecordedGreeting`) ends the call, saved as a voicemail at 0 billed minutes.
  Any doubt, error or an answer slower than 4 s: the AI joins.

Off by default. To change it: edit the line, then run `install.sh` with no AI call running. SamvadX
must be deployed first (without the address, everybody is treated as a person).
Whether the AI service charges for a call it placed that we never answer is not confirmed.
