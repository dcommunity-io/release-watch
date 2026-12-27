# Release Watch

```text
                          .-----------.
          ________________\===========/________________
         /<><></|*  .  *  .  *  .  *  .  *  .  *|\<><><\
        /* . */ |         R E L E A S E         | \* . *\
       /<><></  |           W A T C H           |  \<><><\
      /* . */   |/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\/|   \* . *\
     /<><></    |       [x] TESTS PASSED        |    \<><><\
    /* . */     |       [x] IN PRODUCTION       |     \* . *\
   /<><></      |       [x] HEALTHY             |      \<><><\
  /* . */       |<><><><><><><><><><><><><><><><|       \* . *\
 /#####/        |     +----+  +----+  +----+    |        \#####\
                |     | \/ |  | \/ |  | \/ |    |
                |     | /\ |  | /\ |  | /\ |    |
                |     +----+  +----+  +----+    |
                |       IS IT REALLY DONE?      |
                |*  .  *  .  *  .  *  .  *  .  *|
                |###############################|
                 ===============================
```

**An agent that answers one question: is this release really done? By [dCommunity](https://dcommunity.io), for [Fly.io Hack-mas 2026](https://fly.io/hackmas).**

[![Tests](../../actions/workflows/test.yml/badge.svg)](../../actions/workflows/test.yml) · [Live demo](https://release-watch-camic.sprites.app)

> [!IMPORTANT]
> Release Watch only reads and advises. It never changes anything on GitHub or crates.io.

## What it is

"It shipped" can mean the tests passed, or it was deployed, or it works. Release Watch closes a release only when all three are true for the same revision: the newest test run passed, production is running that revision, and production is healthy. Everything else stays open, with the reason.

**Who it's for:** small teams that ship often and don't have a release manager.

## Who made it

**dCommunity** builds communities and helps brands, creators and small businesses get started with Web3. People there have to trust systems they can't see inside, so Release Watch shows its evidence instead of asking to be believed.

Meet us at [dcommunity.io](https://dcommunity.io).

## How it works

```mermaid
flowchart LR
  S[Every 6 hours] --> R[Release Watch Sprite]
  G[(GitHub, read only)] -->|test runs, staging| R
  L[(crates.io)] -->|live revision, health| R
  R --> Q{Same revision passed, live and healthy?}
  Q -->|yes| D[Advise: close it]
  Q -->|no| H[Keep open, say why]
  D --> E[(Hash-chained evidence)]
  H --> E
```

The live queue follows crates.io, a public service that isn't ours. Release Watch runs on a Fly Sprite and reads test runs and staging deployments through Fly's GitHub connector, with read-only access. It then asks the live site which revision it is running and makes one real data request. The Sprite holds no GitHub token, and its only other internet access is two read-only crates.io addresses.

"Close release" is advice. Release Watch never changes anything on GitHub or crates.io. Every check is added to a hash-chained evidence log. The replay on the page uses made-up events.

## Does it get the verdict right?

Five made-up releases with a known right answer go through the same code that judges the real ones. The live page rechecks them each time it loads.

| Example | What happened | Verdict |
| --- | --- | --- |
| Good | Tests passed, and that revision is live and healthy | Production verified: close it |
| Bad | Live and healthy, an older run passed, but the newest failed | CI failed: hold it |
| Unproven | Tests passed, but a different revision is live | Waiting |
| Unproven | Tests passed and it is live, but the health check did not pass | Waiting |
| Unproven | Live and healthy, but its tests have not finished | Waiting |

Run them with `bun examples.ts`. It fails if any verdict is wrong.

## Run it locally

Needs [Bun](https://bun.sh). From this folder:

```sh
bun test ./server.test.ts
bun watch.ts --serve                # made-up replay on http://127.0.0.1:4178
```

The live queue needs a Sprite with a read-only GitHub connector. There, `bun server.ts` serves the page and `bun agent.ts` runs one check. A Fly automation runs that check every 6 hours.

## Check it yourself

- **In your browser:** choose **Code > Codespaces** to open this repo with Bun ready and the page running.
- **The tests:** `bun test ./server.test.ts`, or see the Actions tab.

<details>
<summary><b>Check that a release really came from this repo</b></summary>

Each release is built and signed on GitHub. Download the archive, then run:

```sh
gh attestation verify release-watch.tar.gz --repo dcommunity-io/release-watch
```

It fails if the file was changed or built anywhere else.
</details>

Found a wrong answer? Open an issue with the **got it wrong** form.

## License

[MIT](LICENSE), copyright dCommunity.
