# Teseo

> Find your way out of the multitasking labyrinth.

Teseo is a personal performance tracker for software development with AI coding agents. It records how you actually work across tasks and projects, then compares **single-tasking** with **multitasking** so you can see which focus patterns produce your best output.

Like Theseus with Ariadne's thread, Teseo keeps a trail of every switch so you can always find your way back to where you were.

## Why

Running several AI coding agents in parallel feels productive, but every switch has a cost: resumption lag, missed agent signals, half-reviewed changes. Wall-clock time hides that cost. Teseo measures **outcomes per focus block** instead, so the comparison between work modes is fair.

## What it tracks

- **Focus blocks**: time spent on one task, tagged with a work mode:
  - single task
  - parallel agents on one project
  - multiple projects at once
- **Context switches**, and who triggered them: you, an external interruption, or an agent finishing or asking for input.
- **Resumption lag**: how long it takes to get productive again after a switch.
- **Agent waits**: time spent waiting on an agent, and agent signals you noticed late or missed.
- **Review vs build time**: how much of a block goes to reviewing agent output versus directing new work.
- **Output per block**: commits, merged PRs, closed tasks, or your own rating of what got done.

## Core ideas

- **Capture automatically where possible.** Switches and agent waits should be recorded from your tools (agent and git hooks), not typed in after the fact.
- **Ready-to-resume notes.** Every switch prompts for a one-line note on where you left off, so coming back is cheap.
- **A personal concurrency cap.** Once the data shows how many agents you can supervise well, Teseo helps you stay at or under that number.
- **Insights, not just logs.** Compare modes side by side and spot the patterns: time of day, task type, number of concurrent agents.

## Platforms

Cross-platform: web and mobile, with sync between devices.

## Status

Early planning. The tech stack has not been chosen yet.

## Background

The design draws on research into context switching, multitasking, and AI coding agents: measure output per focus block, and record switches and agent waits automatically.
