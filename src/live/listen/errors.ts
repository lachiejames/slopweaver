/**
 * Typed domain errors for the listen surface — see `.claude/rules/error-handling.md` for the shape.
 *
 * Two independent unions live here, one per bounded concern within `listen/*`, none sharing a base type
 * with another; the recovery sweep's two (its window math and its durable cadence state) live in
 * `./recoveryErrors.ts`. A concern with only one or two simple, never-branched-on failure messages (`recover.ts`'s
 * own `candidateSurfaceFromChannel`) stays on the default
 * `Result<T, readonly string[]>` rather than gaining a union for its own sake — see each source file's own
 * comments for why.
 */

// ---------------------------------------------------------------------------------------------------------
// SocketTicketError — opening a Socket Mode connection ticket (`appsConnections.ts`).
// ---------------------------------------------------------------------------------------------------------

/**
 * `apps.connections.open` answered JSON that is not either arm its strict boundary declares — a key added, the
 * `url` missing or not `wss://`. The message is the boundary's own, naming the key and never a value.
 */
export interface SocketTicketResponseChangedError {
  readonly code: "SOCKET_TICKET_RESPONSE_CHANGED";
  readonly message: string;
}

/** Slack answered `ok:false`, naming its own error code. */
export interface SocketTicketRefusedError {
  readonly code: "SOCKET_TICKET_REFUSED";
  readonly message: string;
  readonly slackErrorCode: string;
}

/** The `fetch` to `apps.connections.open` itself failed (network, abort, retry exhaustion). */
export interface SocketTicketUnreachableError {
  readonly code: "SOCKET_TICKET_UNREACHABLE";
  readonly message: string;
  readonly cause?: unknown;
}

/** Slack answered with an HTTP status but no parseable JSON body. */
export interface SocketTicketNoBodyError {
  readonly code: "SOCKET_TICKET_NO_BODY";
  readonly message: string;
  readonly status: number;
}

/** Every failure {@link ../listen/appsConnections.openSocketTicket} can produce. */
export type SocketTicketError =
  SocketTicketResponseChangedError | SocketTicketRefusedError | SocketTicketUnreachableError | SocketTicketNoBodyError;

/** Factories for every {@link SocketTicketError} variant. */
export const SocketTicketErrors = {
  /** @returns a {@link SocketTicketNoBodyError} naming the HTTP status Slack answered with */
  noJsonBody: ({ status }: { status: number }): SocketTicketNoBodyError => ({
    code: "SOCKET_TICKET_NO_BODY",
    message: `Slack answered apps.connections.open with HTTP ${String(status)} and no JSON body`,
    status,
  }),

  /** @returns a {@link SocketTicketRefusedError} naming Slack's own refusal code */
  refused: ({ slackErrorCode }: { slackErrorCode: string }): SocketTicketRefusedError => ({
    code: "SOCKET_TICKET_REFUSED",
    message: `Slack refused apps.connections.open: ${slackErrorCode}`,
    slackErrorCode,
  }),

  /** @returns a {@link SocketTicketResponseChangedError} carrying the strict boundary's own message */
  responseChanged: ({ message }: { message: string }): SocketTicketResponseChangedError => ({
    code: "SOCKET_TICKET_RESPONSE_CHANGED",
    message,
  }),

  /** @returns a {@link SocketTicketUnreachableError} wrapping the underlying provider-call failure */
  unreachable: ({ message }: { message: string }): SocketTicketUnreachableError => ({
    code: "SOCKET_TICKET_UNREACHABLE",
    message: `could not reach Slack to open a Socket Mode connection: ${message}`,
  }),
} as const;

// ---------------------------------------------------------------------------------------------------------
// MentionParseError — reading a raw Slack event into a `Mention` (`mention.ts`).
// ---------------------------------------------------------------------------------------------------------

/** Which surface a mention-parse error's prose is about — the two call sites word the same failure differently. */
export type MentionParseSurface = "channel" | "dm";

/** The event's own `type` was not `app_mention`. */
export interface NotAppMentionError {
  readonly code: "NOT_APP_MENTION";
  readonly message: string;
  readonly eventType?: string;
}

/** The event's own `type` was not `message`. */
export interface NotMessageError {
  readonly code: "NOT_MESSAGE";
  readonly message: string;
  readonly eventType?: string;
}

/** The event's own `type` was neither `app_mention` nor `message`. */
export interface UnknownEventTypeError {
  readonly code: "UNKNOWN_EVENT_TYPE";
  readonly message: string;
  readonly eventType?: string;
}

/**
 * The event was (or could not be told apart from) THIS INSTALL'S OWN app — refused so a reply never loops on
 * itself. A DIFFERENT bot's event is not refused here; it reaches the ordinary
 * responder whitelist like a human tag does.
 */
export interface MentionSelfAuthoredError {
  readonly code: "SELF_AUTHORED";
  readonly message: string;
  readonly surface: MentionParseSurface;
  /** See {@link ../listen/mention.SelfAuthoredReason} — never conflated, so the reply names the real cause. */
  readonly reason: "confirmed-match" | "unknown-self-identity" | "ambiguous-app-id-only";
}

/** The event carried a `subtype` — an edit, deletion, join or thread broadcast, never a person addressing the bot. */
export interface MentionHasSubtypeError {
  readonly code: "HAS_SUBTYPE";
  readonly message: string;
  readonly surface: MentionParseSurface;
  readonly subtype: string;
}

/** The event was missing one or more of `channel`/`ts`/`user`. */
export interface MentionMissingFieldsError {
  readonly code: "MISSING_FIELDS";
  readonly message: string;
  readonly surface: MentionParseSurface;
  readonly missing: readonly string[];
}

/** A `message` event's `channel_type` was not `im` — a channel or group DM has other people in it. */
export interface NotDirectMessageError {
  readonly code: "NOT_DIRECT_MESSAGE";
  readonly message: string;
  readonly channelType?: string;
}

/**
 * A 1:1 DM that did not explicitly tag the bot — refused, so the DM answers only what addresses it.
 *
 * `reason` separates "we know who we are and this text does not name us" from "we do not know who we are",
 * because the two have different corrections: the first is a person talking past the bot (or, as once
 * happened, drafting messages as the owner in the bot's own DM), and the second is a failed `auth.test` an
 * operator can fix. Conflating them would report a drafting habit as an outage.
 */
export interface DmNotAddressedError {
  readonly code: "DM_NOT_ADDRESSED";
  readonly message: string;
  readonly reason: "no-tag" | "self-identity-unknown";
}

/**
 * A channel `message` that is not a reply INSIDE a thread — nothing top-level ever wakes the bot.
 *
 * `reason` separates the two shapes because they are different mistakes: `no-thread-ts` is somebody talking
 * in the channel, which is the case this listener has always refused and always will; `is-the-root` is the
 * bot's own scheduled post arriving back as an event, which would otherwise be judged a reply to itself.
 */
export interface NotThreadReplyError {
  readonly code: "NOT_THREAD_REPLY";
  readonly message: string;
  readonly reason: "no-thread-ts" | "is-the-root";
}

/**
 * A channel thread reply whose ROOT was not posted by this install's own bot — the one widening of
 * only-when-addressed, refused everywhere it does not apply.
 *
 * Three reasons, never conflated. `another-author` is the ordinary case: people replying under a human's
 * message, which is the whole channel and must stay silent. `no-parent-user-id` is an event Slack delivered
 * without the field the check reads, refused because unreadable must never mean admitted.
 * `self-identity-unknown` is a failed `auth.test` an operator can fix — the same fail-closed direction
 * {@link DmNotAddressedError} takes for its own missing identity.
 */
export interface ThreadRootNotOursError {
  readonly code: "THREAD_ROOT_NOT_OURS";
  readonly message: string;
  readonly reason: "another-author" | "no-parent-user-id" | "self-identity-unknown";
}

/** A channel thread reply in a conversation thread-reply addressing has not been switched on for. */
export interface ThreadRepliesNotEnabledError {
  readonly code: "THREAD_REPLIES_NOT_ENABLED";
  readonly message: string;
  readonly channel: string;
}

/** Every failure {@link ../listen/mention.parseMentionEvent} (and its three arms) can produce. */
export type MentionParseError =
  | NotAppMentionError
  | NotMessageError
  | UnknownEventTypeError
  | MentionSelfAuthoredError
  | MentionHasSubtypeError
  | MentionMissingFieldsError
  | NotDirectMessageError
  | DmNotAddressedError
  | NotThreadReplyError
  | ThreadRootNotOursError
  | ThreadRepliesNotEnabledError;

/** Factories for every {@link MentionParseError} variant. */
export const MentionParseErrors = {
  /** @returns a {@link MentionSelfAuthoredError}, worded for the surface and for the exact refusal reason */
  selfAuthored: ({
    reason,
    surface,
  }: {
    reason: "confirmed-match" | "unknown-self-identity" | "ambiguous-app-id-only";
    surface: MentionParseSurface;
  }): MentionSelfAuthoredError => {
    const noun = surface === "dm" ? "the direct message" : "the mention";
    const messageByReason: Record<typeof reason, string> = {
      "ambiguous-app-id-only":
        `${noun} carried an app_id but no bot_id, so it cannot be told apart from this install's own app — ` +
        "refused defensively",
      "confirmed-match": `${noun} was posted by this install's own app — refused, because answering it would loop on our own reply`,
      "unknown-self-identity":
        `${noun} was posted by a bot, but this install's own identity is not yet known, so it cannot be ` +
        "confirmed as someone else's — refused defensively",
    };
    return { code: "SELF_AUTHORED", message: messageByReason[reason], reason, surface };
  },

  /** @returns a {@link DmNotAddressedError} naming which of the two causes applies */
  dmNotAddressed: ({ reason }: { reason: "no-tag" | "self-identity-unknown" }): DmNotAddressedError => ({
    code: "DM_NOT_ADDRESSED",
    message:
      reason === "no-tag"
        ? "the direct message did not tag the bot — a DM answers an explicit tag only, exactly like a channel"
        : "the direct message could not be checked for the bot's own tag, because this install's own user id " +
          "is not yet known — refused defensively rather than answering something that may not address us",
    reason,
  }),

  /** @returns a {@link MentionHasSubtypeError} naming the exact subtype, worded for the surface it was found on */
  hasSubtype: ({ surface, subtype }: { surface: MentionParseSurface; subtype: string }): MentionHasSubtypeError => ({
    code: "HAS_SUBTYPE",
    message:
      `${surface === "dm" ? "the direct message" : "the app_mention"} carried subtype \`${subtype}\` — only a ` +
      "plain human message is an address",
    subtype,
    surface,
  }),

  /** @returns a {@link MentionMissingFieldsError} naming every missing field at once, worded for the surface */
  missingFields: ({
    surface,
    missing,
  }: {
    surface: MentionParseSurface;
    missing: readonly string[];
  }): MentionMissingFieldsError => ({
    code: "MISSING_FIELDS",
    message: `${surface === "dm" ? "the direct message" : "the app_mention"} was missing ${missing.join(", ")}`,
    missing,
    surface,
  }),

  /** @returns a {@link NotAppMentionError} naming the event type actually seen */
  notAppMention: ({ eventType }: { eventType: string | undefined }): NotAppMentionError => ({
    code: "NOT_APP_MENTION",
    message: `not an app_mention (event type: ${eventType ?? "absent"}) — a channel answers tags only`,
    ...(eventType === undefined ? {} : { eventType }),
  }),

  /** @returns a {@link NotDirectMessageError} naming the `channel_type` actually seen */
  notDirectMessage: ({ channelType }: { channelType: string | undefined }): NotDirectMessageError => ({
    code: "NOT_DIRECT_MESSAGE",
    message:
      `a message in a ${channelType ?? "unstated"} conversation is not a direct message — only a 1:1 DM counts ` +
      "as addressing the bot, because a channel or group DM has other people in it",
    ...(channelType === undefined ? {} : { channelType }),
  }),

  /** @returns a {@link NotMessageError} naming the event type actually seen */
  notMessage: ({ eventType }: { eventType: string | undefined }): NotMessageError => ({
    code: "NOT_MESSAGE",
    message: `not a message (event type: ${eventType ?? "absent"}) — this parse reads direct messages only`,
    ...(eventType === undefined ? {} : { eventType }),
  }),

  /** @returns a {@link NotThreadReplyError} naming which of the two top-level shapes it was */
  notThreadReply: ({ reason }: { reason: "no-thread-ts" | "is-the-root" }): NotThreadReplyError => ({
    code: "NOT_THREAD_REPLY",
    message:
      reason === "no-thread-ts"
        ? "the channel message is not inside a thread — a channel answers a tag, or a reply under one of this " +
          "bot's own posts, and nothing top-level ever wakes it"
        : "the channel message IS the thread root rather than a reply under one — only a reply is an address",
    reason,
  }),

  /** @returns a {@link ThreadRepliesNotEnabledError} naming the conversation it was refused in */
  threadRepliesNotEnabled: ({ channel }: { channel: string }): ThreadRepliesNotEnabledError => ({
    channel,
    code: "THREAD_REPLIES_NOT_ENABLED",
    message:
      `thread-reply addressing is not switched on for ${channel} — it is opt-in per conversation ` +
      "(`listen --thread-replies <C1,…>`), so a channel nobody named answers tags only",
  }),

  /** @returns a {@link ThreadRootNotOursError} naming exactly which of the three causes applies */
  threadRootNotOurs: ({
    reason,
  }: {
    reason: "another-author" | "no-parent-user-id" | "self-identity-unknown";
  }): ThreadRootNotOursError => {
    const messageByReason: Record<typeof reason, string> = {
      "another-author":
        "the thread this reply sits in was started by somebody else — only a reply under one of this bot's " +
        "OWN posts is an address, so a thread rooted at a human takes the refusal every channel message takes",
      "no-parent-user-id":
        "the thread reply carried no `parent_user_id`, so who started the thread cannot be checked — refused " +
        "defensively rather than guessing that the root was ours",
      "self-identity-unknown":
        "the thread reply could not be checked against this install's own user id, because `auth.test` never " +
        "resolved one — refused defensively, exactly as an unaddressable direct message is",
    };
    return { code: "THREAD_ROOT_NOT_OURS", message: messageByReason[reason], reason };
  },

  /** @returns an {@link UnknownEventTypeError} naming the event type actually seen */
  unknownEventType: ({ eventType }: { eventType: string | undefined }): UnknownEventTypeError => ({
    code: "UNKNOWN_EVENT_TYPE",
    message:
      `neither an app_mention nor a message (event type: ${eventType ?? "absent"}) — this listener answers a ` +
      "channel tag or a direct message, and nothing else",
    ...(eventType === undefined ? {} : { eventType }),
  }),
} as const;
