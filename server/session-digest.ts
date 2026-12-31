import type { ReplyHintT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import type { PaseoReader } from "./sessions";
import { withTimeout } from "./timeout";

export function digestText(text: string): string | null {
  const cleaned = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(?:^|\n)\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)/g, " ")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    !cleaned ||
    /^(?:you['’]ve (?:hit|reached)|you['’]re out of extra usage|claude ai usage limit|usage limit)/i.test(
      cleaned,
    )
  )
    return null;
  return cleaned.length > 480 ? cleaned.slice(0, 479).trimEnd() + "…" : cleaned;
}

const NO_REPLY_NEEDED =
  /\b(?:no\s+necesita\s+nada\s+de(?:l\s+usuario|\s+(?:la\s+usuaria|ti|the\s+user|you))|sin\s+pendientes?\s+para\s+(?:el\s+usuario|la\s+usuaria|ti|the\s+user|you)|nada\s+pendiente\s+de(?:l\s+usuario|\s+(?:la\s+usuaria|ti|the\s+user|you))|no\s+requiere\s+acci[oó]n|nothing\s+(?:is\s+)?needed\s+from\s+(?:you|the\s+user)|no\s+action\s+(?:is\s+)?(?:needed|required)|no\s+reply\s+(?:is\s+)?needed|no\s+user\s+action\s+required)\b/i;

function extractOptionTokens(tail: string): string[] {
  const numbers: string[] = [];
  const letters: string[] = [];
  for (const line of tail.split(/\r?\n/)) {
    const numMatch =
      /^\s*(?:[-*+]\s*)?(?:\*\*)?(?:(?:opci[oó]n|option)\s+)?([1-4])(?:\*\*)?(?:[).:\-]|\s+-)\s+\S/i.exec(
        line,
      );
    if (numMatch && !numbers.includes(numMatch[1])) {
      numbers.push(numMatch[1]);
      continue;
    }
    const letterMatch =
      /^\s*(?:[-*+]\s*)?(?:\*\*)?(?:(?:opci[oó]n|option)\s+([A-D])|([A-D])[).:])(?:\*\*)?\s+\S/i.exec(
        line,
      );
    const letter = (letterMatch?.[1] ?? letterMatch?.[2])?.toUpperCase();
    if (letter && !letters.includes(letter)) {
      letters.push(letter);
    }
  }
  if (numbers.length >= 2) return numbers.slice(0, 4);
  if (letters.length >= 2) return letters.slice(0, 4);
  if (/\b(?:opci[oó]n|option)\s+1\b[\s\S]{1,240}\b(?:opci[oó]n|option)\s+2\b/i.test(tail)) {
    return /\b(?:opci[oó]n|option)\s+3\b/i.test(tail) ? ["1", "2", "3"] : ["1", "2"];
  }
  if (/\b(?:opci[oó]n|option)\s+a\b[\s\S]{1,240}\b(?:opci[oó]n|option)\s+b\b/i.test(tail)) {
    return /\b(?:opci[oó]n|option)\s+c\b/i.test(tail) ? ["A", "B", "C"] : ["A", "B"];
  }
  return [];
}

/**
 * Classifies whether a settled session's final assistant message is waiting on
 * an answer, informal input, an option choice, an "ok" confirmation, or "continue".
 */
export function detectReplyHint(
  rawText: string | null | undefined,
  summaryText?: string | null,
  lang: Language = "en",
): ReplyHintT | null {
  const source = rawText?.trim() || summaryText?.trim() || "";
  if (!source) return null;
  const withoutCode = source
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/[*_`]/g, "")
    .trim();
  if (!withoutCode) return null;

  const lines = withoutCode
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tailLines = lines.slice(-10).join("\n");
  const tail = tailLines.slice(-800);
  const lastParagraph = lines.slice(-3).join(" ");
  const brief = (summaryText ?? "").trim();

  // 1. Options (numbered/lettered list with a choice cue, or explicit option question)
  const optionTokens = extractOptionTokens(tail);
  const hasChoiceCue =
    /\?/.test(lastParagraph) ||
    /\b(?:opci[oó]n|opciones|prefieres|eliges|cu[aá]l\b|qu[eé]\s+camino|alternativa|recomendad[oa]|option|options|choose|prefer|pick|which\s+(?:option|approach|one)|recommended)\b/i.test(
      tail,
    );
  const proseOptions =
    /\b(?:qu[eé]\s+opci[oó]n\b|cu[aá]l\s+(?:de\s+las\s+(?:dos|tres|opciones)|prefieres|eliges|aplicamos|te\s+encaja)|prefieres\s+[^?\n]{2,80}\s+o\s+[^?\n]{2,80}\?|which\s+(?:option|one|approach)\s+(?:do\s+you\s+prefer|should\s+we)|would\s+you\s+prefer\s+[^?\n]{2,80}\s+or\s+[^?\n]{2,80}\?)/i.test(
      lastParagraph,
    ) ||
    (/\b(?:opci[oó]n|option)\s+[1a]\b[\s\S]{1,200}\b(?:opci[oó]n|option)\s+[2b]\b/i.test(tail) &&
      hasChoiceCue);
  if ((optionTokens.length >= 2 && hasChoiceCue) || proseOptions) {
    return {
      kind: "options",
      label:
        optionTokens.length >= 2
          ? t(lang, "hint.optionsList", { tokens: optionTokens.join("/") })
          : t(lang, "hint.options"),
      ...(optionTokens.length >= 2 ? { options: optionTokens } : {}),
    };
  }

  // 2. Ready for "OK" (confirmation / approval to proceed)
  const okInTail =
    /¿\s*(?:lo\s+|la\s+|los\s+|las\s+)?(?:aplico|procedo|ejecuto|despliego|mergeo|subo|commiteo|lanzo|creo|implemento|borro|elimino|cierro|archivo|actualizo|instalo|arranco|empiezo|hago\b|adelante\b)/i.test(
      lastParagraph,
    ) ||
    /¿\s*(?:te\s+parece\s+(?:bien|ok|correcto)|est[aá]s?\s+de\s+acuerdo|me\s+das\s+(?:el\s+)?ok|doy\s+el\s+paso|vamos\s+con\s+(?:esto|ello|esta\s+opci[oó]n|el\s+plan)|lo\s+ves\s+bien|confirmas)\b/i.test(
      lastParagraph,
    ) ||
    /¿\s*quieres\s+que\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:aplique|proceda|ejecute|despliegue|mergee|suba|haga|lance|cree|implemente|actualice|instale|empiece|prepare|abra)\b/i.test(
      lastParagraph,
    ) ||
    /\b(?:dime\s+["'«]?ok["'»]?|responde\s+["'«]?ok["'»]?|dale\s+(?:a\s+)?["'«]?ok["'»]?|espero\s+(?:tu\s+)?(?:ok|confirmaci[oó]n|aprobaci[oó]n)|pendiente\s+de\s+(?:tu\s+)?(?:ok|confirmaci[oó]n|aprobaci[oó]n)|un\s+solo\s+ok\b|conf[ií]rmame\s+(?:si\s+procedo|para\s+proceder)|si\s+te\s+parece\s+bien\s*,?\s*(?:dime\s+ok|lo\s+(?:aplico|hago|ejecuto|despliego|mergeo)))/i.test(
      tail,
    ) ||
    /\b(?:should\s+i\s+(?:proceed|apply|deploy|merge|push|commit|run|create|implement|delete|close|archive|update|install|start)|shall\s+i\s+proceed|do\s+you\s+want\s+me\s+to\s+(?:proceed|apply|deploy|merge|push|commit|run|create|implement|update|install|start)|sound\s+good\?|looks?\s+good\?|reply\s+["'«]?ok["'»]?|say\s+["'«]?ok["'»]?|waiting\s+for\s+(?:your\s+)?(?:ok|confirmation|approval)|pending\s+(?:your\s+)?(?:ok|confirmation|approval)|confirm\s+to\s+proceed)\b/i.test(
      tail,
    );
  const okInBrief =
    !NO_REPLY_NEEDED.test(brief) &&
    /\b(?:espera(?:ndo)?\s+(?:tu\s+)?(?:ok|confirmaci[oó]n|aprobaci[oó]n)|pide\s+(?:ok|confirmaci[oó]n|aprobaci[oó]n)|falta\s+(?:tu\s+)?(?:ok|confirmaci[oó]n)|waiting\s+for\s+(?:your\s+)?(?:ok|confirmation|approval)|asks?\s+for\s+(?:ok|confirmation|approval)|needs?\s+(?:your\s+)?(?:ok|confirmation|approval))\b/i.test(
      brief,
    );
  if (okInTail || okInBrief) {
    return { kind: "ok", label: t(lang, "hint.ok") };
  }

  // 3. Ready for "continue" (paused between steps / waves or inviting continuation)
  const continueInTail =
    /¿\s*(?:seguimos|contin[uú]o|continuamos|pasamos\s+al\s+siguiente|avanzo|sigo)\b/i.test(
      lastParagraph,
    ) ||
    /\b(?:dime\s+["'«]?contin[uú]a["'»]?|responde\s+["'«]?contin[uú]a["'»]?|puedes\s+decir\s+["'«]?contin[uú]a["'»]?|cuando\s+quieras\s+(?:seguimos|contin[uú]o|continuamos|sigo)|listo\s+para\s+continuar|queda\s+listo\s+para\s+(?:el\s+siguiente\s+paso|continuar)|en\s+el\s+siguiente\s+turno\s+contin[uú]o)/i.test(
      tail,
    ) ||
    /\b(?:shall\s+(?:i|we)\s+continue|should\s+i\s+continue|ready\s+to\s+continue|reply\s+["'«]?continue["'»]?|say\s+["'«]?continue["'»]?|move\s+to\s+the\s+next\s+step\?|ready\s+for\s+the\s+next\s+step)\b/i.test(
      tail,
    );
  const continueInBrief =
    !NO_REPLY_NEEDED.test(brief) &&
    /\b(?:listo\s+para\s+continuar|espera\s+["'«]?contin[uú]a["'»]?|puede\s+continuar\s+con\s+["'«]?contin[uú]a["'»]?|ready\s+to\s+continue|waiting\s+for\s+["'«]?continue["'»]?)\b/i.test(
      brief,
    );
  if (continueInTail || continueInBrief) {
    return { kind: "continue", label: t(lang, "hint.continue") };
  }

  // 4. Direct question at the end of the turn
  const lastLine = lines.at(-1) ?? "";
  if (/\?\s*["'»)]*\s*$/.test(lastLine) || /¿[^?]{3,200}\?\s*$/.test(tail)) {
    return { kind: "question", label: t(lang, "hint.question") };
  }

  // 5. Informal request for information, decision, or user action without a question mark
  const inputInTail =
    !NO_REPLY_NEEDED.test(tail) &&
    /\b(?:dime\s+(?:qu[eé]|cu[aá]l|c[oó]mo|d[oó]nde|cu[aá]ndo|si\b)|ind[ií]came|p[aá]same|env[ií]ame|comp[aá]rteme|necesito\s+que\s+(?:me\s+)?(?:digas|indiques|pases|confirmes|des\b|ejecutes|pruebes|compartas)|hace\s+falta\s+que\s+(?:indiques|digas|confirmes|decidas|ejecutes|pases)|falta\s+que\s+(?:(?:el\s+usuario|la\s+usuaria)\s+)?(?:decida|decidas|indique|indiques|confirme|confirmes|ejecute|ejecutes|pruebe|pruebes|pase|pases)|av[ií]same\s+cuando|cuando\s+(?:tengas|puedas|hayas)\b[^.!\n]{0,80}\b(?:av[ií]same|dime|comenta)|pendiente\s+de\s+(?:que\s+decidas|datos|informaci[oó]n|tu\s+decisi[oó]n|tu\s+respuesta)|esperando\s+(?:datos|informaci[oó]n|tu\s+respuesta|tu\s+decisi[oó]n|que\s+indiques)|let\s+me\s+know\s+(?:what|which|how|where|when|if|once)|please\s+(?:share|provide|tell\s+me|send|clarify|confirm)|waiting\s+for\s+(?:your\s+)?(?:input|reply|response|decision|details)|need\s+you\s+to\s+(?:provide|share|tell|confirm|decide|run|test)|pending\s+your\s+(?:input|decision|reply|response))\b/i.test(
      tail,
    );
  const inputInBrief =
    !NO_REPLY_NEEDED.test(brief) &&
    /\b(?:necesita\s+que\s+(?:el\s+usuario|la\s+usuaria|t[uú])|espera\s+que\s+(?:el\s+usuario|la\s+usuaria|t[uú])|falta\s+que\s+(?:el\s+usuario|la\s+usuaria|t[uú])|pendiente\s+de(?:l\s+usuario|\s+(?:la\s+usuaria|ti))|requiere\s+(?:datos|informaci[oó]n|decisi[oó]n\s+de(?:l\s+usuario|\s+(?:la\s+usuaria|ti)))|pide\s+(?:datos|informaci[oó]n|decisi[oó]n)|needs?\s+(?:the\s+user|you)\s+to|waiting\s+for\s+(?:the\s+user|your)\s+(?:input|decision|reply)|requires?\s+(?:user\s+)?(?:input|decision|information))\b/i.test(
      brief,
    );
  if (inputInTail || inputInBrief) {
    return { kind: "input", label: t(lang, "hint.input") };
  }

  return null;
}

export type SessionDigestReader = ((
  agent: {
    id: string;
    status?: string | null;
    updatedAt?: string | number | null;
  },
  paseo?: PaseoReader,
) => Promise<string | null>) & {
  raw(agentId: string): string | null;
};

export function createSessionDigest(
  defaultPaseo?: PaseoReader,
  options: {
    nowMs?: () => number;
    timeoutMs?: number;
    replyBudgetMs?: number;
    /** Next-step brief of a finished turn; null until it exists, then it replaces the digest. */
    brief?: (agentId: string, text: string, settled: boolean) => string | null;
  } = {},
): SessionDigestReader {
  const now = options.nowMs ?? Date.now;
  const cache = new Map<
    string,
    {
      revision: string;
      until: number;
      text: string | null;
      raw: string | null;
      failed: boolean;
    }
  >();
  const pending = new Map<
    string,
    Promise<{ text: string | null; raw: string | null }>
  >();
  let active = 0;
  const waiters: (() => void)[] = [];
  const reader = async (
    agent: {
      id: string;
      status?: string | null;
      updatedAt?: string | number | null;
    },
    callPaseo?: PaseoReader,
  ): Promise<string | null> => {
    // Prefer the long-lived plugin client when provided so background cache
    // warming past replyBudgetMs outlives caller-scoped RPC clients.
    const paseo = defaultPaseo ?? callPaseo;
    if (!paseo?.agents.ref) return null;
    // Only a known resting state counts; an unknown or missing status is treated as mid-turn.
    const settled = agent.status === "idle" || agent.status === "error";
    const show = (found: { text: string | null; raw: string | null }) =>
      (found.raw && options.brief?.(agent.id, found.raw, settled)) ||
      found.text;
    const revision = String(agent.updatedAt ?? "");
    const cached = cache.get(agent.id);
    if (
      cached &&
      cached.until > now() &&
      (cached.failed || cached.revision === revision)
    )
      return show(cached);
    if (agent.status === "closed")
      return cached && !cached.failed && cached.revision === revision
        ? show(cached)
        : null;
    let job = pending.get(agent.id);
    if (!job) {
      job = (async () => {
        if (active >= 4)
          await new Promise<void>((resolve) => waiters.push(resolve));
        else active++;
        let text: string | null = null,
          raw: string | null = null,
          failed = false;
        try {
          // TODO(2026-11-08): use cancellable SDK reads when exposed; timed-out RPCs may finish later.
          const page = await withTimeout(
            paseo.agents.ref!(agent.id).timeline.refetch({
              direction: "tail",
              limit: 48,
              projection: "projected",
            }),
            options.timeoutMs ?? 1000,
          );
          for (const entry of [...page.entries].reverse()) {
            const item = (entry as { item?: { type?: string; text?: unknown } })
              ?.item;
            if (
              item?.type !== "assistant_message" ||
              typeof item.text !== "string"
            )
              continue;
            text = digestText(item.text);
            if (text) {
              raw = item.text;
              break;
            }
          }
        } catch {
          failed = true;
        } finally {
          const next = waiters.shift();
          if (next) next();
          else active--;
        }
        if (cache.size >= 200) cache.delete(cache.keys().next().value!);
        cache.set(agent.id, {
          revision,
          until: now() + (failed ? 10_000 : 60_000),
          text,
          raw,
          failed,
        });
        return { text, raw };
      })().finally(() => pending.delete(agent.id));
      pending.set(agent.id, job);
    }
    // A slow tail warms the cache in the background; the whole overview never waits for the queue.
    return withTimeout(job, options.replyBudgetMs ?? 2000)
      .then(show)
      .catch(() => null);
  };
  reader.raw = (agentId: string): string | null =>
    cache.get(agentId)?.raw ?? null;
  return reader;
}

export function githubRepository(
  remote: string | null | undefined,
): string | null {
  if (!remote) return null;
  let path: string;
  if (/^git@github\.com:/i.test(remote))
    path = remote.slice(remote.indexOf(":") + 1);
  else {
    try {
      const url = new URL(remote);
      if (
        !["https:", "ssh:"].includes(url.protocol) ||
        url.hostname.toLowerCase() !== "github.com" ||
        (url.port && !["22", "443"].includes(url.port))
      )
        return null;
      path = url.pathname.replace(/^\//, "");
    } catch {
      return null;
    }
  }
  const match = path.match(
    /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
  );
  if (
    !match ||
    [match[1], match[2]].some((part) => part === "." || part === "..")
  )
    return null;
  return `${match[1]}/${match[2]}`;
}
