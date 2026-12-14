# X Downloader

A userscript that adds a download button to posts on X (x.com) and saves every photo and video of the post in the best quality X has.

- **One button per post:** it sits in the post's action bar, right after Share, on every post with photos, videos or GIFs (in the timeline, on profiles, in search and on a post's own page). A post that quotes another and has no media of its own saves the quoted post's.
- **Quality:** photos are saved at their original size (`name=orig`), videos and GIFs as the MP4 with the highest bitrate.
- **All photos and videos of a profile:** the menu of a profile's media tab (Videos, Photos, Live broadcasts) gets **Download all** (photos, then videos), **Download all videos** and **Download all photos**. Every file is an ordinary download, saved into a folder named after the account in Downloads: `Downloads/username (Display Name)/…`, or just `Downloads/username/…` when the two are the same. A box in the corner shows the progress and has a Stop button. Posts already downloaded are skipped, so a stopped run carries on where it left off. If X asks to slow down, it waits and carries on by itself.
- **Download history:** a post's button turns blue once it has been downloaded. Downloads are remembered in Tampermonkey's storage.
- **List of downloads:** choose **Downloads** in Tampermonkey's menu to see everything you downloaded, newest first. Each line has a small picture, the account, the text, what was saved, the time and a link, and the list can be searched. Forgetting a line makes its button plain again; the files stay where they are.

Files are named `username (Display Name) - text - id`, with ` - 1`, ` - 2` … when a post has several photos or videos.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Open `x-downloader.user.js` in this repository, click **Raw**, and let Tampermonkey install it. Tampermonkey then updates it by itself when a new version is published here.
3. Reload x.com. The first download may ask to allow downloading several files from x.com.

## Saving into a folder

Saving into the account's folder uses Tampermonkey's own downloads. Once, in Tampermonkey's settings: set **Config mode** to *Advanced*, then under **Downloads** set **Download Mode** to *Browser API*, and allow Tampermonkey to manage downloads when Chrome asks. The default whitelist already holds `.jpg`, `.png` and `.mp4`; if it was changed, add them back. Without this, "Download all" stops and says what to change.

## Note

For personal archiving of content you have the right to keep. Re-uploading other people's content may break X's terms and copyright law. This project is not affiliated with X Corp.
