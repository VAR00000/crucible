# Use the dashboard on your phone and get notifications

[Back to docs](README.md)

Your phone shows the same pages as your computer and gets a push when something needs you. You answer in your superagent chat. The phone only shows.

The dashboard listens on your own computer only. This guide makes it reachable from your phone through [Tailscale](https://tailscale.com/), a private network between your devices. Nothing is opened to the internet.

## Before you start

- Install Tailscale on the computer that runs Crucible and on the phone, and sign in to both with the same login.
- Turn on MagicDNS and HTTPS certificates for your Tailscale network. Notifications need an HTTPS address. The computer's name then appears in a public list of certificates, so rename it first if the name is private. [Tailscale explains how](https://tailscale.com/docs/how-to/set-up-https-certificates).
- On an iPhone or iPad you need iOS or iPadOS 16.4 or later.

## 1. Give the dashboard an HTTPS address

On the computer, run this in your terminal. Use the port from the dashboard's own address if it is not 8240. On Linux, Tailscale may ask you to run it with `sudo`.

```sh
tailscale serve --bg 8240
```

It prints the address, which ends in your Tailscale network's name. This guide writes `https://desk.example.com` for it. Tailscale keeps serving it after a restart.

## 2. Allow that address and your login

Open the global settings file: `%LOCALAPPDATA%\crucible\config.json` on Windows, `~/.local/share/crucible/config.json` on Linux. Add the `dashboard` part and keep what is already there. Use your own address, without a slash at the end, and your own Tailscale login.

```json
{
  "version": 1,
  "dashboard": {
    "origins": ["https://desk.example.com"],
    "tailscaleUsers": ["owner@example.com"]
  }
}
```

You don't have to restart anything. Every device signed in to Tailscale with a login in this list opens the dashboard as you, so list only your own.

On an iPhone or iPad, use the Tailscale login: the installed app has no place to open a sign-in link. On other devices you can leave out `tailscaleUsers` and use a link instead. Run `crucible dashboard --origin https://desk.example.com` and open the link it prints on the phone. The link works once, within five minutes.

## 3. Install it on the phone

1. Open the address in the phone's browser. You should see the **Now** page.
2. Install it as an app. On an iPhone or iPad, choose **Add to Home Screen**.
3. Open Crucible from its new icon. On an iPhone or iPad, notifications work only there, not in the browser.
4. Tap the bell, open **Send notifications to your devices** and choose **Enable on this device**. Allow notifications when the phone asks.

In the same place you choose for each device which kinds of news it gets. **Hide goal names on the lock screen** sends that device a general sentence instead of the goal's name.

## 4. Check that it works

```sh
crucible notify test
```

The phone should show a test notification within a few seconds. The command says how many notifications the push service accepted. That does not prove that the phone showed one, so look at the phone too.

## When it does not work

| What you see | What to check |
| --- | --- |
| The address does not open | Is Tailscale connected on both devices? Does `tailscale serve status` list the address? Does the dashboard open on the computer? |
| An empty page or error 403 | The address in `origins` must match the one in the browser exactly. |
| The page says you are not signed in | `tailscaleUsers` must hold the login the phone uses. |
| **Enable on this device** can't be used | Open the app from its Home Screen icon and by its HTTPS address. Allow notifications for Crucible in the phone's settings. |
| The test was accepted, but nothing arrives | Look at the phone's focus or do-not-disturb mode and its notification settings. Then remove the device in the list and enable it again. |
| The test arrives, but a question did not | A superagent that listens gets a question first. The phone hears of it only when the superagent misses its time or asks for you. Also check which kinds are switched on for the device. |

## Turn it off

Remove the device in the notification list to stop its pushes. `tailscale serve reset` removes everything this computer serves through Tailscale Serve, so check `tailscale serve status` first if you use it for something else. `crucible dashboard --revoke` ends every session that was opened with a link.

**If you lose the phone,** remove it from your Tailscale network first. That cuts it off whichever way it signed in. Then run `crucible dashboard --revoke` and remove the device in the notification list.

More: [sign-in](REFERENCE.md#dashboard-sign-in) and [what is pushed and when](REFERENCE.md#owner-notifications).
