# X Downloader

Save photos, videos and animated GIFs from individual posts or download a profile’s
media in batches on x.com.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. [Install X Downloader](https://raw.githubusercontent.com/ataberkcemunal/x-downloader/main/x-downloader.user.js) and confirm in Tampermonkey.
3. Reload x.com. If prompted, allow multiple downloads for the site.

## Save a post

Click the download button after **Share** in the action bar. It appears in timelines,
profiles, search results and individual posts. One click saves every media item.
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
names match. The progress panel shows the current run. If X limits requests, the script
waits and retries. **Stop** keeps completed files. Run the command again to skip posts
already marked as downloaded.

## Download history

A blue button means the post is in Tampermonkey’s download history. Click it to save
another copy. Open **Downloads** in Tampermonkey to search the list, see what was saved
and when, or return to the original post. Forgetting a post clears its blue marker
and makes it eligible for future batches. Files on disk stay in place.

Use this script only for content you have permission to save. Respect creators’ rights
and X’s terms. This project is independent of X Corp.

[MIT License](LICENSE)
