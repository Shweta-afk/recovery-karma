// Browser SIP endpoint over WebRTC, built on SIP.js. This is what lets an agent place and
// receive calls from inside SamvadX with NO desktop softphone — the Phase-2 goal for the
// SkyCRM integration. It registers the agent's extension against the vendor's SIP-over-WSS
// server, sends/receives INVITEs, and wires the remote audio to an <audio> element.
//
// Framework-agnostic on purpose (no React) so it can be unit-reasoned and driven by the
// `use-webphone.ts` hook. Client-only: imports the browser WebRTC + SIP.js stack.
//
// STATUS: written against SIP.js 0.21.x from its docs; UNVERIFIED against the vendor's WebRTC
// server, which isn't enabled yet (no WSS endpoint supplied). Expect the usual live-account
// surprises — transport params, auth realm, whether the server sends early media, ICE/TURN
// needs. Keep the vendor's WebRTC quirks isolated to this file.

import {
  Inviter,
  Invitation,
  Registerer,
  RegistererState,
  SessionState,
  UserAgent,
  type Session,
  type UserAgentOptions,
} from "sip.js";
import type { WebphoneConfig } from "./config";

/** Resolves once `s` leaves Establishing (or after `ms`), so a hang-up can pick the right request. */
function waitUntilSettled(s: Session, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (s.state !== SessionState.Establishing) return resolve();
    const done = () => {
      clearTimeout(timer);
      s.stateChange.removeListener(onChange);
      resolve();
    };
    const onChange = (state: SessionState) => {
      if (state !== SessionState.Establishing) done();
    };
    const timer = setTimeout(done, ms);
    s.stateChange.addListener(onChange);
  });
}

/** Coarse lifecycle the UI cares about — deliberately parallels the app's CallState vocabulary
 * (see ../types.ts) so the webphone and the REST/sim paths present the same phases. */
export type WebphoneRegState = "unregistered" | "registering" | "registered" | "failed";
export type WebphoneCallState =
  | "idle"
  | "connecting" // outbound INVITE sent, awaiting answer
  | "ringing" // inbound INVITE received, not yet answered
  | "connected"
  | "held"
  | "ended";

export interface WebphoneCall {
  /** SIP Call-ID — correlates to the vendor's `callid` in webhooks/CDR. */
  id: string;
  direction: "outbound" | "inbound";
  /** Far-end number/URI (debtor for outbound, caller for inbound). */
  remote: string;
  state: WebphoneCallState;
  muted: boolean;
  /** On hold on this computer: the far end can't hear the agent, nor the agent them. */
  held?: boolean;
  startedAt: number;
  connectedAt?: number;
  /** Why the call ended, set as it ends (2026-12-22, Productive Dial calls dropping after a few
   *  seconds): "local:<why>" = this phone hung up, "remote_bye[: Reason]" = SkyCRM sent BYE,
   *  "media_failed" = the audio connection died, "terminated" = anything else. */
  endCause?: string;
}

export interface WebphoneEvents {
  onRegState?: (state: WebphoneRegState, detail?: string) => void;
  onCall?: (call: WebphoneCall | null) => void;
  /** Fired on transport connect/disconnect so the UI can show "reconnecting". */
  onTransport?: (connected: boolean) => void;
  onError?: (message: string) => void;
}

/** One browser SIP endpoint. Create → connect() → register(); then call()/answer()/hangup().
 * Single active call at a time (click-to-call model); extend to a Map for multi-line later. */
export class SipWebphone {
  private ua: UserAgent | null = null;
  private registerer: Registerer | null = null;
  private session: Session | null = null;
  private call: WebphoneCall | null = null;
  private readonly remoteAudio: HTMLAudioElement;

  constructor(
    private readonly config: WebphoneConfig,
    private readonly events: WebphoneEvents = {},
    /** The <audio> element the far-end stream is attached to. The hook supplies a real element;
     * a detached one is created if omitted (audio still plays — it need not be in the DOM). */
    remoteAudioEl?: HTMLAudioElement,
  ) {
    this.remoteAudio =
      remoteAudioEl ??
      (typeof document !== "undefined"
        ? document.createElement("audio")
        : ({} as HTMLAudioElement));
    this.remoteAudio.autoplay = true;
  }

  // ─── Connection + registration ───────────────────────────────────────────────

  async connect(): Promise<void> {
    const uri = UserAgent.makeURI(`sip:${this.config.extension}@${this.config.domain}`);
    if (!uri) throw new Error(`Invalid SIP URI for extension ${this.config.extension}`);

    const options: UserAgentOptions = {
      uri,
      displayName: this.config.displayName,
      authorizationUsername: this.config.extension,
      authorizationPassword: this.config.password,
      // keepAliveInterval: a tiny keep-alive every 25 s, so an idle connection isn't dropped along
      // the way (gateway, NAT) while this side still thinks it's registered — SkyCRM then refuses
      // calls as "Unavailable" (SX-3106) with the pill showing ready (2026-11-16).
      transportOptions: { server: this.config.wssUrl, keepAliveInterval: 25 },
      // Media: browser mic → far end, far-end audio → our <audio>. No video.
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: {
          iceServers: this.config.iceServers,
          ...(this.config.iceTransportPolicy
            ? { iceTransportPolicy: this.config.iceTransportPolicy }
            : {}),
        },
        constraints: { audio: true, video: false },
      },
    };

    this.ua = new UserAgent(options);

    // Surface transport up/down so the UI can show a reconnecting state rather than a dead call.
    this.ua.transport.stateChange.addListener((state) => {
      this.events.onTransport?.(String(state) === "Connected");
    });

    // Inbound calls arrive as delegate.onInvite.
    this.ua.delegate = {
      onInvite: (invitation: Invitation) => this.handleInboundInvite(invitation),
    };

    await this.ua.start(); // opens the WebSocket
  }

  async register(): Promise<void> {
    if (!this.ua) throw new Error("connect() must be called before register()");
    // Re-register every ~2 min (default 10): a registration SkyCRM lost is noticed and renewed fast.
    this.registerer = new Registerer(this.ua, { expires: 120 });
    this.registerer.stateChange.addListener((state) => {
      switch (state) {
        case RegistererState.Registered:
          this.events.onRegState?.("registered");
          break;
        case RegistererState.Unregistered:
          this.events.onRegState?.("unregistered");
          break;
        case RegistererState.Terminated:
          this.events.onRegState?.("failed", "Registration terminated");
          break;
      }
    });
    this.events.onRegState?.("registering");
    // Clear every other registration of this extension at SkyCRM first (REGISTER Contact: *).
    // A Zoiper left registered, or a tab on an old route, otherwise stays registered for up to an
    // hour, and SkyCRM rang it first: 8620's calls on 2026-11-04 rang a dead registration for 30 s,
    // reached the browser only after SkyCRM had given up, and ended NO ANSWER. One extension is
    // one agent, so the phone that connects last is the one that rings.
    // unregister() resolves when the request is SENT; registering before the reply arrives is
    // refused as "REGISTER already in progress", so wait for the answer (or 5 s at most).
    const registerer = this.registerer;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(done, 5000);
      const finish = () => {
        clearTimeout(timer);
        done();
      };
      registerer
        .unregister({ all: true, requestDelegate: { onAccept: finish, onReject: finish } })
        .catch(finish); // nothing registered elsewhere / refused: register normally anyway
    });
    try {
      await this.registerer.register();
    } catch (err) {
      this.events.onRegState?.("failed", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  // ─── Outbound ─────────────────────────────────────────────────────────────────

  /** Place a call to `target` (a bare number/extension — the domain is appended). Rejects if a
   * call is already active (single-line). */
  async dial(target: string): Promise<void> {
    if (!this.ua) throw new Error("Webphone is not connected");
    if (this.session) throw new Error("A call is already in progress");

    const targetUri = UserAgent.makeURI(`sip:${target}@${this.config.domain}`);
    if (!targetUri) throw new Error(`Invalid dial target: ${target}`);

    const inviter = new Inviter(this.ua, targetUri, {
      sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
    });
    this.session = inviter;
    this.setCall({
      id: inviter.request.callId ?? `out-${Date.now()}`,
      direction: "outbound",
      remote: target,
      state: "connecting",
      muted: false,
      startedAt: Date.now(),
    });
    this.wireSession(inviter);

    try {
      await inviter.invite();
    } catch (err) {
      this.events.onError?.(err instanceof Error ? err.message : String(err));
      this.teardownCall("ended");
    }
  }

  // ─── Inbound ────────────────────────────────────────────────────────────────────

  private handleInboundInvite(invitation: Invitation): void {
    if (this.session) {
      // Already on a call — reject the second with "busy".
      void invitation.reject({ statusCode: 486 });
      return;
    }
    this.session = invitation;
    const remote =
      invitation.remoteIdentity.uri.user ?? invitation.remoteIdentity.displayName ?? "unknown";
    this.setCall({
      id: invitation.request.callId ?? `in-${Date.now()}`,
      direction: "inbound",
      remote,
      state: "ringing",
      muted: false,
      startedAt: Date.now(),
    });
    this.wireSession(invitation);
  }

  /** Answer the current inbound (ringing) call. */
  async answer(): Promise<void> {
    if (!this.session || !(this.session instanceof Invitation)) {
      throw new Error("No inbound call to answer");
    }
    await this.session.accept({
      sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
    });
  }

  // ─── Controls ───────────────────────────────────────────────────────────────────

  /** End / cancel / decline the current call, whatever its state. */
  async hangup(reason = "hangup"): Promise<void> {
    const s = this.session;
    if (!s) return;
    this.endCause ??= `local:${reason}`;
    const end = async () => {
      switch (s.state) {
        case SessionState.Initial:
        case SessionState.Establishing:
          // Outbound not yet answered → cancel; inbound not yet answered → reject.
          if (s instanceof Inviter) await s.cancel();
          else if (s instanceof Invitation) await s.reject();
          break;
        case SessionState.Established:
          await s.bye();
          break;
        // Terminating/Terminated: nothing to do.
      }
    };
    try {
      await end();
    } catch (err) {
      // Most often a race: the auto-answer completed between reading the state and rejecting
      // (reject() is refused once the call is Established). Try once more against the new
      // state — a BYE — before giving up. An answered call can sit in Establishing (our 200 OK
      // sent, the ACK not back yet) where neither reject() nor bye() is allowed; retrying at once
      // failed the same way and left the borrower in the agent's ear after End (2026-12-07), so
      // wait for it to finish connecting first.
      if (s.state === SessionState.Establishing) await waitUntilSettled(s, 4000);
      try {
        await end();
      } catch (err2) {
        this.events.onError?.(err2 instanceof Error ? err2.message : String(err ?? err2));
        // Keep the session if it is still up, so End can be pressed again. Clearing it here used
        // to hide the call from the page (and silence it) while the borrower stayed connected,
        // with no button left that could end it.
        if (s.state === SessionState.Established || s.state === SessionState.Establishing) return;
      }
    }
    if (this.session === s) this.teardownCall("ended");
  }

  /** Mute/unmute the local mic by toggling the outbound audio track(s). False when there is no
   *  microphone track to change — the call is then NOT shown as muted. */
  setMuted(muted: boolean): boolean {
    return this.setAudio(muted, !!this.call?.held);
  }

  /** Hold: microphone off and the far end silent here, until resumed. Mute is kept apart, so
   *  resuming a call that was muted before the hold leaves it muted. */
  setHeld(held: boolean): boolean {
    return this.setAudio(!!this.call?.muted, held);
  }

  private setAudio(muted: boolean, held: boolean): boolean {
    const tracks = (this.peerConnection()?.getSenders() ?? [])
      .map((s) => s.track)
      .filter((t) => t?.kind === "audio");
    if (!this.call || tracks.length === 0) return false;
    for (const t of tracks) t!.enabled = !muted && !held;
    this.remoteAudio.muted = held;
    this.setCall({ ...this.call, muted, held });
    return true;
  }

  /** DTMF keypad during a live call (IVR navigation, extension transfer). */
  sendDtmf(tones: string): boolean {
    const pc = this.peerConnection();
    const dtmf = pc?.getSenders().find((s) => s.track?.kind === "audio")?.dtmf;
    if (!dtmf?.canInsertDTMF) return false;
    // insertDTMF replaces whatever is still queued, so keep keys typed quickly.
    dtmf.insertDTMF(dtmf.toneBuffer + tones);
    return true;
  }

  async disconnect(): Promise<void> {
    try {
      await this.hangup();
      await this.registerer?.unregister();
      await this.ua?.stop();
    } catch {
      /* best-effort teardown */
    } finally {
      this.registerer = null;
      this.ua = null;
      this.session = null;
      this.setCall(null);
    }
  }

  getCall(): WebphoneCall | null {
    return this.call;
  }

  // ─── Internals ────────────────────────────────────────────────────────────────

  private wireSession(session: Session): void {
    this.endCause = null;
    // A BYE from SkyCRM: the far end (or SkyCRM itself) ended the call. Its Reason header, when
    // present, says why. The delegate must accept the BYE itself.
    session.delegate = {
      ...session.delegate,
      onBye: (bye) => {
        if (this.session === session) {
          const why = bye.request.getHeader("Reason");
          this.endCause ??= why ? `remote_bye: ${why}`.slice(0, 160) : "remote_bye";
        }
        void bye.accept();
      },
    };
    session.stateChange.addListener((state) => {
      switch (state) {
        case SessionState.Establishing:
          if (this.call?.direction === "outbound") this.updateCallState("connecting");
          break;
        case SessionState.Established:
          this.attachRemoteMedia(session);
          this.watchMedia(session);
          this.updateCallState("connected", { connectedAt: Date.now() });
          break;
        case SessionState.Terminated:
          if (this.session === session) this.teardownCall("ended");
          break;
      }
    });
  }

  /** Remember when the audio connection (ICE) fails, so a call it kills says so. */
  private watchMedia(session: Session): void {
    const pc = this.peerConnectionOf(session);
    if (!pc) return;
    pc.addEventListener("iceconnectionstatechange", () => {
      if (this.session !== session) return;
      if (pc.iceConnectionState === "failed") this.endCause ??= "media_failed";
    });
  }

  /** Pull the far-end audio track off the peer connection into the <audio> element. */
  private attachRemoteMedia(session: Session): void {
    const pc = this.peerConnectionOf(session);
    if (!pc) return;
    const remoteStream = new MediaStream();
    for (const receiver of pc.getReceivers()) {
      if (receiver.track) remoteStream.addTrack(receiver.track);
    }
    this.remoteAudio.srcObject = remoteStream;
    void this.remoteAudio.play().catch(() => {
      // Autoplay can be blocked until a user gesture — the hook plays on the answer/dial click.
    });
  }

  /** What is arriving on the current call's far-end audio: RTP packets/bytes and the summed
   *  audio energy (≈0 = silence). null when there is no call or the browser gives no stats. Used to
   *  tell "nothing reaches us" (network / media path) from "SkyCRM sends silence" (2026-11-17,
   *  Listen/Whisper rang the manager but nobody heard anything). */
  async audioStats(): Promise<{ packets: number; bytes: number; energy: number | null } | null> {
    const pc = this.peerConnection();
    if (!pc) return null;
    const report = await pc.getStats();
    let found: { packets: number; bytes: number; energy: number | null } | null = null;
    report.forEach((r) => {
      const s = r as RTCStats & {
        kind?: string;
        packetsReceived?: number;
        bytesReceived?: number;
        totalAudioEnergy?: number;
      };
      if (s.type !== "inbound-rtp" || s.kind !== "audio") return;
      found = {
        packets: (found?.packets ?? 0) + (s.packetsReceived ?? 0),
        bytes: (found?.bytes ?? 0) + (s.bytesReceived ?? 0),
        energy:
          s.totalAudioEnergy === undefined
            ? (found?.energy ?? null)
            : (found?.energy ?? 0) + s.totalAudioEnergy,
      };
    });
    return found;
  }

  private peerConnection(): RTCPeerConnection | null {
    return this.session ? this.peerConnectionOf(this.session) : null;
  }

  private peerConnectionOf(session: Session): RTCPeerConnection | null {
    // SIP.js stashes the RTCPeerConnection on the SessionDescriptionHandler.
    const sdh = session.sessionDescriptionHandler as
      { peerConnection?: RTCPeerConnection } | undefined;
    return sdh?.peerConnection ?? null;
  }

  private updateCallState(state: WebphoneCallState, patch?: Partial<WebphoneCall>): void {
    if (!this.call) return;
    this.setCall({ ...this.call, state, ...patch });
  }

  private teardownCall(finalState: WebphoneCallState): void {
    this.lastEndCause = this.endCause ?? "terminated";
    if (this.call) this.setCall({ ...this.call, state: finalState, endCause: this.lastEndCause });
    this.endCause = null;
    this.session = null;
    if (this.remoteAudio) this.remoteAudio.muted = false;
    if (this.remoteAudio && "srcObject" in this.remoteAudio) this.remoteAudio.srcObject = null;
    // Let the UI observe the terminal state, then clear.
    this.setCall(null);
  }

  /** Why the current call is ending, while it ends (see WebphoneCall.endCause). */
  private endCause: string | null = null;
  /** The last ended call's cause; read once the call is gone (React may never see the ended state). */
  lastEndCause: string | null = null;

  private setCall(call: WebphoneCall | null): void {
    this.call = call;
    this.events.onCall?.(call);
  }
}
