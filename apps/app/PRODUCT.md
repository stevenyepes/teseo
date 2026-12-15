# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

Android phone (capture ideas on the go, review metrics) and the web app on a Mac (managing features: board, Today, Week). A Rust CLI (`teseo`) integrates with coding agents. iOS maybe later. The Expo codebase serves Android and web.

## Users

One person: Steven, a software developer running 1 to 2 personal and 1 to 2 work projects at once, with 2 to 4 AI coding agents (Claude Code, Codex) in parallel. He keeps each project's plan mostly in his head. On the phone he is away from the desk; on the web he sits next to his terminals while agents work.

## Product Purpose

Teseo is a feature pipeline for personal projects that times itself. Ideas captured on the phone move through five stages (Idea, Discovery, Orchestrating, Testing, Done); agent hooks record when he is focused, steering agents, waiting on them, or testing by hand, with no tagging. Success: an idea captured in under 10 seconds, every planned feature visible with a stage, and after two weeks a measured answer to "do days with more features in flight finish more features?"

## Positioning

It measures attention from the agents' own hook events, per feature, and compares his days by how many features were in flight. Not a time tracker (no timers to start) and not a generic kanban: the feature's stage tells Teseo how to read agent events.

## Operating Context

- Phone: one-handed, quick, often offline. Capture, then glance at metrics.
- Desk (web on Mac): beside terminals running agents. Board management, evening review of Today, weekly review of Week on Sunday or Monday.
- CLI: `teseo start <feature>`, `teseo test`; hooks write to a local queue that syncs.

## Capabilities and Constraints

- Time states: Discovery and Testing count as Focus; Steering (an agent stopped, waiting for him) and Waiting (all agents working) are orchestration; Away is not counted.
- Metrics: features finished, focus hours, testing hours, waiting hours and share, steering hours, missed-signal minutes, bounce-backs (Testing back to Orchestrating), features in flight (1, 2, 3, 4+).
- Today edits are overrides; raw events are never changed. Fixing a wrong block must take two taps or fewer.
- The weekly verdict waits for 10 hours of data per level; early weeks show numbers without conclusions.
- Offline-first (PowerSync local SQLite). Web build stays static.
- Only metadata leaves the machine: never prompts, code or diffs.

## Brand Commitments

- Name: Teseo (Theseus). Tagline: "Find your way out of the multitasking labyrinth." The myth (Ariadne's thread, the labyrinth) should be visible in the design, per Steven.
- Theme follows the system (light and dark both first-class).
- Calm and roomy, not dense.
- References for craft level: ClickUp (UX), Cashew (personal finance app), Bevel (health tracking). Dislikes: Notion.

## Evidence on Hand

No real usage data yet. Any numbers in mockups are synthetic and must be labelled as such.

## Product Principles

1. Zero tagging: the app infers, the person only corrects.
2. Measured over felt: show outcomes per hour of attention, never impressions. The one exception is an optional one-tap day rating for the single versus multi experiment: asked at most once a day, stored as a raw fact, and shown only beside measured numbers, never as an outcome on its own.
3. Capture faster than forgetting: the phone path to a saved idea is one screen.
4. Honest about thin data: no verdict until there is enough of it.
5. Private by construction: metadata only.
