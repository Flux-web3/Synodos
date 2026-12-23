# States of a paged list

`/discover`, `/signals`, `/watchlist`, `/alerts` and `/fundamentals` show their list with `PagedList` (`apps/web/src/components/Paging.tsx`) on top of `usePaged` (`apps/web/src/lib/usePaged.ts`). A list is always in exactly one of these states:

| State | When | What is shown |
| --- | --- | --- |
| Loading | no answer yet to the present request | placeholder rows, `aria-busy` |
| Not available | the first request failed | "The … could not be loaded. This does not mean that there are none.", the reason, *Try again* |
| Empty | the last answer to the present request was empty | the empty text of the page, announced as a status |
| Filled | entries, and the last request succeeded | the entries, their number, *Load more* or "end of list" |
| Partial | a further page failed | the entries, "Only the first N … are shown", *Try again* for that page only |
| Not refreshed | entries of the same request exist, but asking again failed | the entries in a dashed frame (alerts and signals), when they were loaded, *Try again* |

The empty text never appears after a failure, also not for a list that was empty before: then it says that there were none at that time.

## What happens to entries that are shown already

1. **Another filter or search:** they are removed at once, before the answer is there. They are no answer to the new question.
2. **The same list again** (the inbox every 30 seconds and after a new alert, *Try again*, back to a filter that is still held): they stay until the answer replaces them. The list then starts at its first page again; further pages follow by scrolling or *Load more*.
3. **That refresh fails:** they stay and are marked as not refreshed. A further page that loads does not remove the mark, because it says nothing about the pages before it. The same failure again is not announced again.
4. **A further page fails:** they stay. It is not asked for again until the person asks or the list is refreshed.
5. **Answers in the wrong order:** only the answer to the latest request counts; an earlier one that arrives late is discarded.
6. **Double requests and entries:** while one request runs, no further page is asked for and *Try again* does nothing. An entry that is in two pages is shown once.

After a successful *Try again* its button is gone; the keyboard focus moves to the list. Trade history and the decision log use `usePaged` without `PagedList`: they show the error of the last request above the entries and no empty text next to it.
