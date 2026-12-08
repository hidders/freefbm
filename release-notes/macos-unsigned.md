
## Opening FreeFBM on macOS

The macOS build is not signed with an Apple Developer ID, so the first time you open it macOS may say that FreeFBM "is damaged and can't be opened" or "cannot be opened because Apple cannot check it for malicious software". After copying FreeFBM to Applications, remove the quarantine flag in Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/FreeFBM.app
```

If macOS only warns that it can't check the app, you can instead right-click (or Control-click) FreeFBM in Applications and choose **Open**, or allow it under System Settings › Privacy & Security.
