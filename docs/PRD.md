# Product Requirements Document

Version: MVP v1

> This is the product vision — the *what / why / for whom*. It is the source that gets decomposed into tickets (`roadmap/tasks.json`). It is **not** an architecture constraint; when it disagrees with a canonical doc in `data-model/`, `client/`, or `backend/`, the canonical doc wins on *how*, the PRD wins on *what*.

## In one line

AI turns sources into a knowledge map inside Obsidian, and the user learns the material directly through that map — combining spatial memory and spaced repetition.

## Slightly more than one line

A **knowledge map** is a set of cards and the relationships between them that expresses the structure of a topic.

Marble is an Obsidian plugin that lets you quickly build a knowledge map, understand a topic while inside it, and then keep improving that topic over time.

```
Source → Knowledge Map → Learning inside the map
```

The user loads sources (text, notes, articles), and AI helps auto-create knowledge cards, structure the material, and review it through built-in spaced repetition (SRS).

The core idea: break topics down visually and fast (because AI helps), build a knowledge map, and then review and memorize those topics **inside the same map**. It unites spatial memory and SRS.

The knowledge map is **not the output of the AI** — it is the primary learning environment. The user studies a topic by interacting with the map, its relationships, and its structure. AI helps not only build the map but gradually improve it as the user learns.

## Product loop

```
Source
  → AI builds the knowledge map
  → User understands the topic
  → The map improves
  → New relationships appear
  → Understanding deepens
  → SRS reinforces the topic
```

## Problem

Today the learning process is fragmented:

- notes live in one place;
- AI is used separately;
- review happens in Anki or similar.

Two deeper gaps:

- Even though visual tools exist, heavy learners live deep inside Obsidian ("Obsidian slaves") and won't leave it.
- Nothing unites **spatial memory** and **SRS**.

Because of this, the user constantly switches between apps and loses context — which slows learning and hurts understanding. Putting everything in one place removes those losses.

## Target audience

- "Obsidian slaves" — people who live inside Obsidian.
- People who study a lot and work through hard topics.

Especially useful for people already using Canvas to structure information visually.

## User story

1. I'm studying a new topic.
2. I load an article or a video.
3. AI analyzes the material and creates a set of cards on the Canvas.
4. Cards are grouped by topic automatically, and relationships are drawn between them.
5. Once AI has generated a proposal, I can accept it, regenerate, or reject it.
6. I can edit the cards manually.
7. During review, a card shows a prompt.
8. After a click, the answer is revealed.
9. I mark "Know" or "Don't know."

The system saves the result and schedules cards for the next review.

## MVP feature list

- Custom Canvas.
- Loading context from notes, pasted text, and articles.
- AI generation of cards, edges, and groups (most basic versions).
- Editable Markdown cards.
- Card grouping.
- Review mode.
- "Know / Don't know" system.
- Card state expressed through color and animation.
- AI understands Source Context.
- AI understands Canvas Context.
- User can edit the generation system prompt.

*(Authoritative in/out-of-scope list lives in `roadmap/MVP.md`.)*

## Value proposition

The product lets the user:

- Turn knowledge sources into an interactive, highly structured map that helps understand and remember topics right inside Obsidian.
- Have AI turn a complex topic into a visual model of understanding.
- See the relationships between ideas.
- Review material without leaving the Canvas.
- Stay inside the Obsidian ecosystem.
- Combine spatial memory with spaced repetition.
- Learn not just facts, but the connections between ideas — with maximally comfortable UI/UX.

The user never switches between Obsidian, AI tools, and review systems.

## Knowledge map evolution

The map is **not static**. As the user learns, **AI** can:

- find weakly-connected cards;
- find missing relationships;
- propose new groups;
- propose merging cards;
- propose splitting oversized cards;
- find gaps in knowledge.

As the user learns, the **user** can:

- change card text and content;
- disable / add / remove sources.

## Map design principles

By default AI tries to:

- create the minimum necessary number of cards;
- avoid overloaded cards;
- maximize the number of useful relationships;
- build clear groups;
- keep the map readable;
- keep the structure suitable for learning.

*(These principles are enforced in generation — see `backend/AI.md`, generation principles.)*
