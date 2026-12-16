# AI Playground

A desktop app that runs chat, agent and media-generation models locally on Intel GPUs, organised
around the presets a user picks.

## Modes

**Mode**:
A group of presets the user picks between in the prompt bar: Assistant, Audio, Image Gen, Image
Edit or Video. Picking a Mode selects the preset last used in it.
_Avoid_: tab, view

**Hardware Mode**:
The hardware profile the whole app runs as: essentials, studio, or studio for NVIDIA CUDA. It
decides which Components are offered and which presets exist.
_Avoid_: Product Mode, Mode, installation mode

**Assistant**:
The Mode holding the conversational presets, the Agent presets and the saved Agents.
_Avoid_: Chat mode, Agent mode

**Assistant preset**:
The general preset of the Assistant Mode, and the one Agents run on.
_Avoid_: Agent Maker

**Media Mode**:
A Mode that runs one media preset directly: Audio, Image Gen, Image Edit or Video. The Assistant
reaches media only through its tools, so it is not a Media Mode. The user can hide all Media Modes.
_Avoid_: direct media preset, media gen mode

## Sessions

**Session**:
The unit of work the user sees in the sessions panel: one continuous history in which any mix of
presets can take turns. A new Session starts only when the user asks for one, and starts on the
Assistant preset — with Default Settings, or with another Session's Session Settings when the user
starts it from that Session. Nothing else of that Session comes along but, when started from its
row, its Session Group.
_Avoid_: user session, agent session, conversation, thread, clone, duplicate

**Title**:
What a Session is called in the sessions panel: its Name if it has one, otherwise its first prompt,
shortened.

**Name**:
A Title the user gave a Session explicitly. It changes what the Session is called, not where it is
listed.
_Avoid_: rename (as a noun), label

**Session Group**:
A named group of Sessions the user creates, listed in the sessions panel and expanded to show its
Sessions. A Session is in at most one Session Group; deleting a Session Group keeps its Sessions.
_Avoid_: folder, project, collection, category

**Pinned Session**:
A Session the user keeps at the top of the sessions panel, above Session Groups and Recent
Sessions, until unpinned. Pinning does not take a Session out of its Session Group.
_Avoid_: favourite, starred

**Recent Session**:
A Session that is neither pinned nor in a Session Group, listed by when it was last used.

**Harness**:
The agent engine an Assistant Session's turns or an Agent's runs work on: the built-in AI
Playground agent (Pi) or Hermes Agent. A Session picks it before its first turn and keeps it
after; so, under Hermes, does its Workspace. Hermes works in the Workspace and is shown none of the
other Mounted Folders, which its first turn takes off the Session's list; it is not sandboxed, so
the Workspace is where it starts, not a limit on what it can reach.
_Avoid_: engine, backend, runtime

**Harness Session**:
The agent harness's own conversation inside a Session: one per chat preset chatted with there,
carrying its full context across its turns, plus a fresh one for each Agent Run, which its
Follow-ups continue.
_Avoid_: Pi session, agent session

**Turn**:
One preset's run in a Session: a single prompt and everything it does until it settles. A Session
has at most one Turn at a time.
_Avoid_: task, request, generation, message

**Stopping**:
A Turn whose cancellation the user has asked for but whose engine has not yet released it. It is
still the Turn in flight, not a finished one.
_Avoid_: cancelled, aborted, stopped

**Cancelled**:
A Turn that ended because the user stopped it, as opposed to one that failed or completed.
_Avoid_: stopped, aborted

**Session History**:
The append-only record of everything that happened in a Session, in order — which preset ran, what
it was asked, and what it produced.
_Avoid_: transcript, log

**History Entry**:
One turn's record in the Session History.

**Workspace**:
The one Mounted Folder of a Session that is starred: where its turns' Artifacts land and where its
agents work. Always read-write. An Agent may override it while it is active in the Session. Game
Agent and Quick Coder work in their game's folder instead.
_Avoid_: Session Folder, output folder, media folder

**Artifact**:
A file a turn produced or brought in for the user — an image, video, 3D model or audio clip, a
Website Screenshot or a Page Image — kept in the Workspace it was produced in.
_Avoid_: media item, output, generation

**Attached Document**:
A document the user attached in a Session for its turns to search. It belongs to that Session
alone and stays with it whichever folder is its Workspace.
_Avoid_: RAG document, knowledge base

**Paused Session**:
A Session, or a Trial Run, whose turn is waiting on the user, for example to approve a model
download or a VRAM warning.
_Avoid_: blocked session, stuck session

**In View**:
A Session or Trial Run is In View when the user can see it: a Session when it is the one showing
and neither the Agent Library nor App Settings is over it, a Trial Run when the Agent Library
shows that Agent's Trial Run. What a Paused Session asks waits until it is In View, and the user is
alerted meanwhile.
_Avoid_: visible, active, focused, on screen

**In-flight Work**:
Work the user started that has not finished: a turn, a queued or running media run, or an Agent
Run. It is what stops the app from closing silently.
_Avoid_: busy, active session, running process

**Session Update**:
A short templated digest of the History Entries a chat preset missed since its own last turn in
the Session, handed to it with the next prompt. Never a model-written summary; an Overview Summary
is the model-written kind, and belongs to Overviews.
_Avoid_: session summary, recap

## Overviews

**Overview**:
A single HTML file about the Sessions that were active in one time range: for each, its Title, that
Session's Overview Summary, its work counts, and a picture when one fits. A snapshot taken when it
is asked for, not a view that stays current; not an Artifact, and it shows no turns.
_Avoid_: dashboard, digest, recap, session summary, report

**Work counts**:
What one Session produced, folded by code from its History Entries when an Overview is written:
pictures, videos, 3D models, audio clips, transcriptions and Agent Runs.
They describe the Session's whole work, not the requested range, and no model writes or sees them.
_Avoid_: statistics, stats, metrics, KPIs

**Overview Summary**:
The model-written account a Session keeps of its whole work while it is Included in Overviews,
refreshed as each of its turns finishes. One per Session, not one per turn or time range.
_Avoid_: session summary, recap, digest, card text

**Overview Summary update**:
The pass that writes or refreshes a Session's Overview Summary at the end of one of its turns. It
runs in its own context, belongs to no Agent and has no Session of its own, and is not a Step.
_Avoid_: summary step, subagent, background summariser

**Included in Overviews**:
The per-Session switch, off by default: consent for the Session to keep an Overview Summary, and for
that summary and one picture to appear in files the user may share. Turning it off cancels a running
update and keeps the summary unused; turning it back on reuses it, updating only what changed while
it was off.
_Avoid_: shared, exported, reachable

## Capabilities

**Model Capability**:
One of the four tri-state flags a model carries — Vision, Reasoning, Tool calling, Agentic —
read by the model pickers and the Model Library: yes, no, or unknown. Not the agent's
**Capability**: that is a bundle of tools for a Session's agent turns, this describes the model.
_Avoid_: capability flag

**Capability**:
A named bundle of tools a Session's agent turns can use, ticked per Session in its Agent
settings; unticking one takes its tools away from every agent turn there. A few are on by
default for every new Session — Files and shell, Media generation, Document search, Web
access and Website screenshots — and the rest are the user's to opt into.
_Avoid_: skill, plugin, tool

**Tool**:
One action a Capability gives the agent that the user can switch off on its own while the
Capability stays on — Generate media, Transform image, Text To Speech, Speech To Text and
Capture screenshot inside Media generation.
_Avoid_: media gen tool (say which: the Capability or the Tool)

**Enable Request**:
The yes/no question the assistant asks in a Session when the user wants something a switched-off
Capability, Tool or Media Preset could do; a yes switches it on in that Session's Session
Settings, from the current Turn onwards.
_Avoid_: enable card, enable offer, ghost tool

**Readable Page**:
The text-and-list form of a web page the assistant reads: its visible text, its links, its
fields and its main images, each described in the page's own words. It is a page as words to
read, not markup to parse.
_Avoid_: the HTML, scrape, dump

**Page Image**:
An image a web page shows — a product photo, a poster, a listing picture — saved into the
Workspace exactly as the site serves it, picked from the Readable Page by Web access. It is the
site's own file: not a picture of the page, which is a Website Screenshot, and not something the
assistant made. When a user asks for "a screenshot" of a thing on a page, a Page Image is usually
what they mean.
_Avoid_: downloaded image, web image, scraped image

**Website Screenshot**:
A picture of a web page, taken to show the user and kept in the Workspace as an Artifact. The
assistant may capture any web page, or a page of the Session's own work, and nothing more
happens on the page: it can only look. A capture takes the page's viewport at a fixed desktop size;
it never targets an element and never scrolls below the fold. The capture looks at the page on
its own and shares no window and no page state with the web tools. The capture Web debugging
makes of a page it is inspecting is one of its own actions, not a Website Screenshot, and a
picture of the user's screen is a Window Screenshot. An image the page itself shows is a Page
Image, saved as it is rather than captured.
_Avoid_: browser screenshot, debug screenshot, page capture

**Window Screenshot**:
A picture of a window on the user's own screen, taken by Media generation to show what the
user sees — the desktop, an app, a browser the user had open. It captures the user's machine,
not the web; a page the assistant went to is a Website Screenshot.
_Avoid_: screen recording, page capture, website screenshot

## Media

**Media Specialist**:
The helper that turns a request for an image, video or 3D model into the Media Preset that makes
it and the settings to run it with.
_Avoid_: media agent, media subagent

**Media Preset**:
An image, video or 3D preset — the one a Media Mode runs directly, and the one the Media
Specialist picks for a request. Each can be switched off per Session so the assistant does not
use it.
_Avoid_: workflow, comfy preset

**Source Image**:
The existing image a request for media transforms: an image the user attached, or an earlier
result.
_Avoid_: input image, reference image

## Agents

**Agent**:
A named, repeatable piece of work, available to every Session: an ordered list of Steps run with
its own Settings Template, by hand or on a Schedule. It is made in the Agent Library and no Session
owns it.
_Avoid_: Task, job, automation

**Agent Library**:
The one place, opened over whatever Session is showing, where Agents are created, edited,
scheduled and tried out. It belongs to no Session, and leaving it loses nothing.
_Avoid_: Agent Maker, Agents view, agent manager

**Model Library**:
The one place where models are browsed, downloaded and deleted: a tab of App Settings. It belongs
to no Session.
_Avoid_: Model Manager, Models view

**Step**:
One instruction in an Agent's ordered list. An Agent Run is given all its Steps at once and decides
how to carry them out: in order, conditionally, repeatedly, or by asking the user.
_Avoid_: task, stage

**Start Prompt**:
Text the user gives when starting an Agent, for that Agent Run only. It goes in with the Steps and
applies to every Step it is relevant to; starting without one runs the Steps as written.
_Avoid_: task, run instructions, input

**Settings Template**:
The settings an Agent's runs use, fixed on the Agent rather than taken from the Session. A setting
it leaves out, such as the model, comes from the Assistant preset's Default Settings, never from
the Session.

**Schedule**:
The recurring interval at which an Agent runs by itself in one existing Session, set in the Agent
Library. An Agent can have Schedules in several Sessions but at most one per Session; a Schedule
ends with its Session or its Agent.

**Agent Run**:
One conversation with an Agent inside the Session it was started or scheduled in. It starts by
giving the Agent all its Steps at once, in a fresh Harness Session with no context from the
Session, and its Follow-ups continue it until the Agent is run again. It works with its Session's
Workspace and Mounted Folders, unless the Agent overrides either. Its result is the
final answer of its first turn and the Artifacts that turn produced.
_Avoid_: Task Run, Task Session, scheduled session

**Follow-up**:
A prompt sent to an Agent without running its Steps: a later turn of the Agent's latest Agent Run
or Trial Run, and how the user answers a question the run asked. An Agent that has not run yet
takes none.
_Avoid_: Agent chat, chat with agent

**Draft**:
An Agent's unsaved edits, kept until they are saved or discarded. Only Trial Runs use it;
Schedules and every other run keep using the saved Agent until the Draft is saved.
_Avoid_: working copy, pending changes

**Trial Run**:
A run of an Agent's Draft started in the Agent Library, to try it out. It belongs to no Session;
it and its Follow-ups are thrown away, with their Artifacts, when the next Trial Run of that Agent
starts or the app quits.
_Avoid_: test run, try-out, throwaway session

**Mounted Folder**:
A folder on the user's machine that the Assistant preset's turns or an Agent's runs can reach,
listed in the Session Settings or, as an override of the Session's, in the Agent's Settings
Template, and either read-only or read-write. Every Session has at least one, its Workspace, which the app provides until the user
stars another, and which the user can never take off the list. Taking any other one off the list ends its access,
never the Artifacts made in it.
_Avoid_: extra folder, attached folder

## Channels

**Channel**:
A messaging app through which the user reaches the app from elsewhere: Telegram, Slack or LAN chat.
_Avoid_: Home Agent, bot, integration

**Reachable Session**:
A Session that can be reached from Channels — from every Channel that is set up. Every new Session
starts reachable; the user can turn it off per Session. Of Sessions, only a Reachable Session sends
Notifications or takes Answers.
_Avoid_: remote session, Home Agent thread

**Channel Session**:
The Reachable Session that a Channel's messages go to unless they answer a Notification. Each
Channel has its own; the Session open on the desktop never changes it, but starting an Agent from
the Channel in a new Session makes that Session its Channel Session. The other way round, each
deliberate move of the Channel Session (`/load`, `/new`, an Agent start) brings it into view on
the desktop; plain messages and Answers never do.
_Avoid_: current session, active thread, focused session

**Notification**:
A message a turn in a Reachable Session, or in a Trial Run whose Agent may notify, sends to
Channels: something it chose to tell the user, its reply to an Answer, or word that it paused or
failed. A reply to something sent from a Channel goes
to that Channel alone; every other Notification goes to every Channel.
_Avoid_: push, alert

**Answer**:
A reply to a Notification, sent from a Channel. It runs as a turn in the Harness Session that sent
the Notification, so answering an Agent Run's or a Trial Run's Notification is a Follow-up.
_Avoid_: reply (as a noun), response

**Start Prompt Request**:
A message asking the user, in a Channel, for the Start Prompt of one Agent in one Reachable Session,
or in a new Session made only once the reply arrives. The first reply to it starts that Agent Run
there with the reply as its Start Prompt; it is not an Answer, and it is forgotten when the app
quits.
_Avoid_: prompt question, pending start

## Settings

**Session Settings**:
A preset's settings as they apply within one Session; changing them affects no other Session.

**Default Settings**:
A preset's saved settings, copied into a Session the first time that preset is used there.
_Avoid_: preset settings, global settings

**Machine Settings**:
Settings that apply to every Session on this machine at once — Hardware Mode, device, Component
install, speech engine and voice. Changing one changes it for every Session.
_Avoid_: global settings

**App Settings**:
The dialog holding app-wide preferences: language, prompt bar style, HuggingFace access,
Permissions, the Developer Access controls, the Component Manager and the Model Library. Opened
from the header, never from inside a Session.
_Avoid_: global settings, preferences

## Developer

**Developer Access**:
Whether this build exposes developer-only controls: on in a build run from source, or in a
packaged build whose Debug Controls switch is on. It reveals the extra Settings → Developer rows
and the other developer-only entry points, the Bug Report among them.
_Avoid_: developer mode, debug mode, dev mode, dev-only, debug build

**Bug Report**:
A developer-only, per-Session bundle the user saves and attaches to a bug report. It carries the
Session's record, its history ledger, the app logs that overlap the Session, the harness records
it references, and the machine's environment. Conversation text is included; attachments and
Workspace media never are.
_Avoid_: support bundle, diagnostics bundle, log dump, export

## Components

**Component**:
An installable piece of the app, enabled or disabled as a unit: a backend service (the core
services, llama.cpp, OpenVINO, ComfyUI, a speech sidecar, Channels) or a built-in feature set up
beside them (Hybrid Cloud).
_Avoid_: backend (for Hybrid Cloud), dependency, package

**Component Manager**:
The tab of App Settings where Components are installed, enabled, repaired and updated, and where
the Hardware Mode and the default GPU are set. The Setup Wizard shows the same panel on first run.
_Avoid_: Installation Manager, component settings, setup

**Setup Wizard**:
The first-run screen that picks the Hardware Mode, the default GPU and which Components to
install. Afterwards it is opened only to run setup again.
_Avoid_: installer, setup, Component Manager

## Themes

**Built-in Theme**:
A Theme that ships with the app. The user can pick it but never change it; app updates may.
_Avoid_: default theme, preset theme, standard theme

**Custom Theme**:
A Theme the user made by saving changed colours of another one. The user can rename,
recolour, reset and delete it.
_Avoid_: user theme, edited theme

**Base Theme**:
The Built-in Theme a Custom Theme was made from. Resetting a Custom Theme gives it its Base
Theme's colours again.
_Avoid_: parent theme, template

**Editing Mode**:
How a theme's colours are edited: Simple (the user picks its Main Colours and the app works out
the rest) or Advanced (the user sets every colour). Each Custom Theme has exactly one at a time;
edits to a Built-in Theme carry theirs into the Custom Theme that saving them creates.
_Avoid_: simple theme, advanced theme

**Way Back**:
The theme button and its menu, which every theme must leave visible so the user can always
switch to a readable one. It is the only thing a theme is required to keep readable.
_Avoid_: minimal rule, readability check, blocking pairs

**Main Colours**:
The few colours the user picks for a Custom Theme in Simple mode: Background, Panels, Text,
Accent and Accent text.
_Avoid_: colour roles, base colours, seed colours

**Derived Colours**:
Every colour of a Custom Theme that is not a Main Colour. In Simple mode the app works them out
from the Main Colours; in Advanced mode the user sets them like any other.
_Avoid_: calculated colours, generated colours, secondary colours
