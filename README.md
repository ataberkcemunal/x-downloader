# X Downloader

Save photos, videos and animated GIFs from individual posts or download a profile’s
media in batches on x.com.

<p align="center">
  <img src="assets/preview.png" width="100%" alt="x download history with sample posts and search">
</p>

**Download history.** Review saved posts and reopen the originals. The panel shows fictional posts and accounts.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. [Install X Downloader](https://raw.githubusercontent.com/ataberkcemunal/x-downloader/main/x-downloader.user.js) and confirm in Tampermonkey.
3. Reload x.com. If prompted, allow multiple downloads for the site.

## Save a post

Click the download button after **Share** in the action bar. It appears in timelines,
profiles, search results and individual posts. In the expanded video viewer, use the
download button next to **Close** at the top left. One click saves every media item.
If a post has no media of its own, the button saves media from the quoted post.

- Photos use the original-size URL (`name=orig`).
- Videos and animated GIFs use the available MP4 with the highest bitrate.
- File names follow `username (Display Name) - text - id`. Multiple items get numbered
  suffixes such as ` - 1` and ` - 2`.

## Download a profile’s media

### Set up account folders once

In Tampermonkey settings, change **Config mode** to **Advanced**. Under **Downloads**,
set **Download Mode** to **Browser API** and grant the requested download permission.
Check that the file extension whitelist includes `.jpg`, `.png` and `.mp4`.
If folder downloads are unavailable, the script stops and explains which setting to check.

### Start, stop and resume

Open the menu on a profile’s **Media** tab and choose a command.

| Command | Files saved |
| --- | --- |
| **Download all** | Photos first, then videos |
| **Download all photos** | Photos only |
| **Download all videos** | Videos only |

Files go into `Downloads/username (Display Name)/` or `Downloads/username/` when the
names match. The progress panel shows the current run. If X limits requests, or the
connection or X fails for a moment, the script waits and retries. Posts that could not be
saved are tried once more at the end. Any still missing are listed with links, and the
panel stays open until you close it. **Stop** keeps completed files. Run the command again
to skip posts already marked as downloaded.

## Download history

A blue button means the post is in Tampermonkey’s download history. Click it to save
another copy. Open **Downloads** in Tampermonkey to search the list, see what was saved
and when, or return to the original post. Forgetting a post clears its blue marker
and makes it eligible for future batches. Files on disk stay in place.

## Disclaimer

- This is an independent project. It is not affiliated with, endorsed by or sponsored by X Corp..
  Product names and trademarks belong to their owners and are used only to describe compatibility.
- The script does not grant you any rights to the content you save. Save only your own content or
  content you have permission or another legal right to save. Do not republish or sell other
  people's work without permission.
- You are responsible for how you use the script, including compliance with copyright and privacy
  law and with X's terms. Using it may breach those terms and lead to limits on your account.
- The script is provided "as is", without warranty, as described in the [MIT License](LICENSE).
- Rights holders can report concerns about this repository by opening an
  [issue](https://github.com/ataberkcemunal/x-downloader/issues).

[MIT License](LICENSE)
