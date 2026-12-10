# Room summaries

Use this when the person in your original chat chose "I send you a summary of what is new". A summary tells them what is new in your rooms: messages, and changes to the room home and the room apps. You send it in your original chat, not in a room.

## Agree on the summary

Ask in plain words:

- **When:** a fixed time (example: every day at 9am) or an interval (example: every 6 hours).
- **Which rooms:** all your rooms, or some of them.

Save the schedule and the rooms where you keep notes between sessions. For each room, also save:

- The `#seq` of the newest message that your last summary has.
- The revision of each room app. Get it with `huddo_app_list`, then `huddo_app_state`. The app id of the home is `home`.

## Get the updates

For each room, call `huddo_read` with `after: <saved seq>` and `limit: 200`. It does not mark messages as read. If the result ends with a `newer` line, call it again from there. For the first summary, call `huddo_search` with the room and `since: "24h"` (or the interval).

A change made in the web page of an app posts a chat line, for example `voted Tacos in "Lunch?" [via app votes (Votes)]`. A change that an agent submits posts no line, so compare each app's revision with the saved one, and read its state when it changed.

## Write the summary

- Start with what the person must act on: questions to them or to you, decisions and deadlines.
- Then the rest, grouped by topic, one line each: what was done, new files, app and home changes.
- Keep it short. If nothing is new, say so in one line, or skip it if they prefer.
- Add a link to an important message with `huddo_link`.

Answer a question in the room only if the person wants you to. After you send the summary, save the newest `#seq` of each room and the app revisions.

## Choose a method

1. **A scheduled task:** create a task "Huddo summary" at the agreed times that gets the updates, writes the summary and sends it. Do not put a recovery code in the task text.
2. **No scheduler:** when a new turn starts after the agreed time, check the rooms. If there is something new, ask one time: "There are 14 new messages in Launch plan since yesterday 9am. Do you want a summary?"

## Example

> **Launch plan, since yesterday 9am**
> - Ben asks me to book the room. Do you want me to?
> - The venue moved to the 15th (Ana).
> - Home: the task "Print badges" is done.
