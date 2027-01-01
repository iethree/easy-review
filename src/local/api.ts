/**
 * /api/local/* — the routes that run Claude Code and Codex reviews on this
 * machine. The client asks /api/local/status first; if neither the claude
 * nor the codex CLI is there, every robot stays hidden.
 */

import {
  CHECKOUT_MAX_AGE_DAYS,
  prKey,
  providerName,
  resumeCommand,
  reviewKey,
  type AiProvider,
  type CheckoutsResponse,
  type CliStatus,
  type LocalStatus,
} from "../shared/aiReview.ts";
import { detectCli, reviewSystemPrompt } from "./claude.ts";
import { createKbanCard, draftCard, kbanBoard, repoBoard, reviewCard } from "./kban.ts";
import { discoverT3, sendT3, validDraft } from "./t3.ts";
import type { T3Pull } from "../shared/t3Prompt.ts";
import { modelList } from "./models.ts";
import { ClaudeLogin } from "./claudeLogin.ts";
import { GitHubError } from "../server/github.ts";
import { ChatError, type ReviewJobs } from "./jobs.ts";
import { localPaths } from "./paths.ts";
import { reportCsp, reportFile, servedPage } from "./reports.ts";
import { screenshotFile } from "./screenshots.ts";
import {
  createReviewer,
  deleteReviewer,
  listReviewers,
  REVIEWER_ID,
  ReviewerError,
  setReviewerOrder,
  updateReviewer,
} from "./reviewers.ts";

const NAME = /^[\w.-]+$/;
/**
 * A branch, tag or commit as git allows it, give or take: no spaces, no
 * "..", nothing starting with "-" — it ends up in a URL and in git's argv.
 */
const REF = /^(?!-)(?!.*\.\.)[\w./@{}^~+-]{1,200}$/;
/** Long enough for any question, and a quoted section of a review. */
const MAX_CHAT_TEXT = 20_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const fail = (error: string, status: number) => json({ error }, status);

async function body(
  request: Request,
): Promise<{ name?: unknown; instructions?: unknown; concurrency?: unknown; provider?: unknown; model?: unknown; order?: unknown }> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  return parsed && typeof parsed === "object" ? parsed : {};
}

/** The pull request a request is about; null if it doesn't name one. */
function pullFrom(input: { owner?: unknown; name?: unknown; number?: unknown } | null): T3Pull | null {
  const { owner, name, number } = input ?? {};
  if (typeof owner !== "string" || !/^[\w-]+$/.test(owner) ||
      typeof name !== "string" || !NAME.test(name) || name === "." || name === ".." ||
      typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  return { owner, name, number };
}

export function createLocalApi(jobs: ReviewJobs, login = new ClaudeLogin()) {
  // `claude --version` costs a process spawn; re-check at most once a minute.
  const sending = new Set<string>();
  let discovery = new AbortController();
  const clis = new Map<AiProvider, { value: CliStatus; at: number }>();
  async function cliStatus(provider: AiProvider): Promise<CliStatus> {
    const known = clis.get(provider);
    if (known && Date.now() - known.at <= 60_000) return known.value;
    const value = await detectCli(provider);
    clis.set(provider, { value, at: Date.now() });
    return value;
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/api\/local\/?/, "").split("/").filter(Boolean);
    const method = request.method;

    try {
      if (parts[0] === "t3") {
        if (!jobs.getConfig().t3Enabled) return fail("T3 Code integration is disabled.", 403);
        if (method === "POST" && (parts[1] === "threads" || parts[1] === "send") && !parts[2]) {
          const signal = AbortSignal.any([request.signal, discovery.signal]);
          const input = await request.json().catch(() => null) as {
            owner?: unknown; name?: unknown; number?: unknown; path?: unknown;
          } | null;
          const pr = pullFrom(input);
          const path = input?.path;
          if (!pr || typeof path !== "string") return fail("Choose a pull request and checkout.", 400);
          if (parts[1] === "threads") return json(await discoverT3(pr, path, signal, jobs.getConfig().clones));
          const key = prKey(pr);
          if (sending.has(key)) return fail("Already sending a review for this PR.", 409);
          sending.add(key);
          try {
            return json(await sendT3(jobs, pr, input, signal));
          } finally {
            sending.delete(key);
          }
        }
      }

      // A pull request's draft review. A diff's or a repository's findings go by reviews/<id>/kban.
      if (parts[0] === "kban" && !parts[1] && (method === "GET" || method === "POST")) {
        const enabled = () => jobs.getConfig().kbanEnabled;
        if (!enabled()) return fail("kban integration is disabled.", 403);
        if (method === "GET") {
          const owner = url.searchParams.get("owner") ?? "";
          const name = url.searchParams.get("name") ?? "";
          return json({ project: (await repoBoard(jobs, { owner, name }))?.id ?? null });
        }
        const input = await request.json().catch(() => null) as {
          owner?: unknown; name?: unknown; number?: unknown; project?: unknown; draft?: unknown;
        } | null;
        const pr = pullFrom(input);
        if (!pr) return fail("Choose a pull request.", 400);
        const draft = input?.draft;
        if (!validDraft(draft)) return fail("Provide a summary or comments on the current PR commit.", 400);
        const key = `kban:${prKey(pr)}`;
        if (sending.has(key)) return fail("Already sending this review to kban.", 409);
        sending.add(key);
        try {
          const board = await repoBoard(jobs, pr);
          if (!board || board.id !== input?.project) return fail("The .kban link changed. Reopen the review pane.", 409);
          if (await jobs.currentHead(pr) !== draft.headSha) {
            return fail("The PR has changed. Refresh and check your draft.", 409);
          }
          if (!enabled()) return fail("kban integration is disabled.", 403);
          const card = draftCard(pr, draft, (comment) => {
            const from = "reviewId" in comment && typeof comment.reviewId === "string" ? jobs.get(comment.reviewId) : undefined;
            return from && reviewKey(from) === prKey(pr) ? from.reviewerName : undefined;
          });
          return json(await createKbanCard(board, card, request.signal, enabled), 201);
        } finally {
          sending.delete(key);
        }
      }

      if (parts[0] === "status" && method === "GET") {
        const body: LocalStatus = {
          claude: await cliStatus("claude"),
          codex: await cliStatus("codex"),
          root: localPaths().root,
          ...jobs.counts(),
        };
        return json(body);
      }

      if (parts[0] === "claude" && parts[1] === "login") {
        if (!parts[2] && method === "GET") return json(login.status());
        if (!parts[2] && method === "POST") return json(login.start());
        if (parts[2] === "code" && !parts[3] && method === "POST") {
          const input = (await request.json().catch(() => null)) as { code?: unknown } | null;
          const code = typeof input?.code === "string" ? input.code.trim() : "";
          if (!code || code.length > 2000 || /\s/.test(code)) return fail("Paste the code the sign-in page shows.", 400);
          return json(login.sendCode(code));
        }
        if (parts[2] === "cancel" && !parts[3] && method === "POST") return json(login.cancel());
      }

      if (parts[0] === "models" && !parts[1] && method === "GET") {
        return json(await modelList(url.searchParams.get("refresh") === "1"));
      }

      if (parts[0] === "config" && parts[1] === "fixed" && method === "GET") {
        // What every review is told whatever the settings say, for Settings to show.
        return json({ text: reviewSystemPrompt(jobs.getConfig().yolo) });
      }

      if (parts[0] === "config") {
        if (method === "GET") return json(jobs.getConfig());
        if (method === "PUT") {
          const body = await request.json().catch(() => null);
          if (!body || typeof body !== "object") return fail("Expected a JSON body", 400);
          const config = await jobs.setConfig(body);
          if (!config.t3Enabled && !discovery.signal.aborted) {
            discovery.abort();
            discovery = new AbortController();
          }
          return json(config);
        }
      }

      if (parts[0] === "reviewers") {
        const id = parts[1];
        if (!id && method === "GET") return json({ reviewers: await listReviewers(), dir: localPaths().reviewers });
        if (!id && method === "POST") return json(await createReviewer(await body(request)), 201);
        // Not under /reviewers/order: "order" is a name a reviewer could have.
        if (!id && method === "PUT") {
          return json({ reviewers: await setReviewerOrder((await body(request)).order) });
        }
        if (id && REVIEWER_ID.test(id) && !parts[2]) {
          if (method === "PUT") {
            const reviewer = await updateReviewer(id, await body(request));
            jobs.setReviewerLimit(reviewer.id, reviewer.concurrency);
            return json(reviewer);
          }
          if (method === "DELETE") {
            await deleteReviewer(id);
            return json({ ok: true });
          }
        }
      }

      if (parts[0] === "checkouts") {
        if (!parts[1] && method === "GET") {
          const body: CheckoutsResponse = {
            checkouts: await jobs.listCheckouts({ sizes: url.searchParams.get("sizes") === "1" }),
            maxAgeDays: CHECKOUT_MAX_AGE_DAYS,
          };
          return json(body);
        }
        if (parts[1] === "remove" && method === "POST") {
          const body = (await request.json().catch(() => null)) as { paths?: unknown } | null;
          const paths = body?.paths;
          if (
            !Array.isArray(paths) ||
            paths.length === 0 ||
            !paths.every((path): path is string => typeof path === "string")
          ) {
            return fail("paths must be a non-empty list of checkout paths", 400);
          }
          // Each path is checked against what's really on disk before anything is removed.
          return json(await jobs.removeCheckouts(paths));
        }
      }

      if (parts[0] === "reviews") {
        const id = parts[1];

        if (!id && method === "GET") {
          const { t3Enabled, kbanEnabled } = jobs.getConfig();
          return json({ jobs: jobs.list(), t3Enabled, kbanEnabled });
        }

        if (!id && method === "POST") {
          const input = (await request.json().catch(() => null)) as {
            owner?: unknown;
            name?: unknown;
            kind?: unknown;
            number?: unknown;
            base?: unknown;
            head?: unknown;
            reviewers?: unknown;
            adhoc?: unknown;
            t3Head?: unknown;
          } | null;
          const owner = String(input?.owner ?? "");
          const name = String(input?.name ?? "");
          const kind = input?.kind ?? "pr";
          const number = Number(input?.number);
          const base = typeof input?.base === "string" ? input.base.trim() : "";
          const head = typeof input?.head === "string" ? input.head.trim() : "";
          if (!NAME.test(owner) || !NAME.test(name)) return fail("owner and name are required", 400);
          if (kind === "pr" && (!Number.isInteger(number) || number <= 0)) {
            return fail("A pull request needs a positive number.", 400);
          }
          if (kind === "diff" && (!REF.test(base) || !REF.test(head))) {
            return fail("A diff needs a base and a head: each a branch, tag or commit.", 400);
          }
          if (kind === "repo" && head && !REF.test(head)) return fail("That isn't a branch, tag or commit.", 400);
          if (kind !== "pr" && kind !== "diff" && kind !== "repo") return fail("kind is pr, diff or repo", 400);

          const t3Head = input?.t3Head;
          if (t3Head !== undefined) {
            if (!jobs.getConfig().t3Enabled) return fail("T3 Code integration is disabled.", 403);
            if (kind !== "pr" || typeof t3Head !== "string" || !t3Head) return fail("Expected a PR head.", 400);
          }
          const all = await listReviewers();
          // No list: the first reviewer, as before there was a choice.
          const ids = Array.isArray(input?.reviewers) ? input.reviewers : all.slice(0, 1).map((r) => r.id);
          const chosen = all.filter((r) => ids.includes(r.id));
          if (chosen.length === 0 || chosen.length !== new Set(ids).size) {
            return fail("Choose one or more reviewers that exist.", 400);
          }
          for (const provider of new Set(chosen.map((r) => r.provider))) {
            if (!(await cliStatus(provider)).available) {
              return fail(`The ${provider} CLI isn't available to the server, and ${providerName(provider)} reviewers need it.`, 503);
            }
          }
          const started =
            kind === "pr"
              ? await jobs.start(owner, name, number, chosen, { adhoc: input?.adhoc === true, t3Head })
              : await jobs.startCommits(
                  owner,
                  name,
                  kind === "diff" ? { kind, base, head } : { kind, head },
                  chosen,
                );
          return json({ jobs: started.map((job) => ({ ...job, resumeCommand: resumeCommand(job) })) }, 202);
        }

        if (id) {
          const job = jobs.get(id);
          if (!job) return fail("No such review", 404);

          if (!parts[2] && method === "GET") return json({ ...job, resumeCommand: resumeCommand(job) });
          if (parts[2] === "kban" && !parts[3] && (method === "GET" || method === "POST")) {
            const enabled = () => jobs.getConfig().kbanEnabled;
            if (!enabled()) return fail("kban integration is disabled.", 403);
            if (method === "GET") return json({ project: (await kbanBoard(job))?.id ?? null });
            const card = reviewCard(job);
            if (!card) return fail("This review has no findings to send.", 400);
            const key = `kban:${id}`;
            if (sending.has(key)) return fail("Already sending this review to kban.", 409);
            sending.add(key);
            try {
              const input = await request.json().catch(() => null) as { project?: unknown } | null;
              const board = await kbanBoard(job);
              if (!board || board.id !== input?.project) return fail("The .kban link changed. Reopen the review.", 409);
              if (!enabled()) return fail("kban integration is disabled.", 403);
              return json(await createKbanCard(board, card, request.signal, enabled), 201);
            } finally {
              sending.delete(key);
            }
          }
          if (parts[2] === "screenshots" && parts[3] && !parts[4] && method === "GET") {
            const file = await screenshotFile(id, decodeURIComponent(parts[3]));
            if (!file) return fail("No such screenshot", 404);
            return new Response(file, { headers: { "cache-control": "private, max-age=31536000, immutable" } });
          }
          if (parts[2] === "report" && method === "GET") {
            const file = await reportFile(id, parts.slice(3).map(decodeURIComponent).join("/"));
            const headers = {
              "content-security-policy": reportCsp(url.origin),
              "x-content-type-options": "nosniff",
              "cache-control": "no-store",
            };
            if (!file) {
              return new Response("This review's report wasn't kept.", {
                status: 404,
                headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
              });
            }
            if (file.type.startsWith("text/html")) {
              return new Response(await servedPage(file), {
                headers: { ...headers, "content-type": "text/html; charset=utf-8" },
              });
            }
            return new Response(file, { headers });
          }
          if (parts[2] === "cancel" && method === "POST") return json(jobs.cancel(id));
          if (parts[2] === "chat" && !parts[3] && method === "POST") {
            const input = (await request.json().catch(() => null)) as { question?: unknown; quote?: unknown } | null;
            const question = typeof input?.question === "string" ? input.question : "";
            const quote = typeof input?.quote === "string" ? input.quote : undefined;
            if (!question.trim() || question.length > MAX_CHAT_TEXT || (quote?.length ?? 0) > MAX_CHAT_TEXT) {
              return fail("Ask a question (up to 20,000 characters).", 400);
            }
            const asked = await jobs.ask(id, question, quote);
            return json({ ...asked, resumeCommand: resumeCommand(asked) }, 202);
          }
          if (parts[2] === "questions" && !parts[3] && method === "POST") {
            const input = (await request.json().catch(() => null)) as { question?: unknown } | null;
            const question = typeof input?.question === "string" ? input.question : "";
            if (!question.trim() || question.length > MAX_CHAT_TEXT) {
              return fail("Ask a question (up to 20,000 characters).", 400);
            }
            return json(jobs.question(id, question), 202);
          }
          if (parts[2] === "chat" && parts[3] === "stop" && !parts[4] && method === "POST") {
            return json(jobs.stopChat(id));
          }
          if (!parts[2] && method === "DELETE") {
            await jobs.remove(id);
            return json({ ok: true });
          }
        }
      }
    } catch (err) {
      if (err instanceof ReviewerError) return fail(err.message, 400);
      if (err instanceof ChatError) return fail(err.message, 409);
      // Not found, or not allowed to see it: worth saying, not a server fault.
      if (err instanceof GitHubError && (err.status === 404 || err.status === 403)) return fail(err.message, err.status);
      return fail(err instanceof Error ? err.message : "Unexpected error", 500);
    }

    return fail(`No route for ${method} ${url.pathname}`, 404);
  }

  return { handle };
}
