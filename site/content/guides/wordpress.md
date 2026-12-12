---
title: How to add live chat to a WordPress site | Dinghy
nav: WordPress
description: Add the Dinghy live chat to WordPress with a header and footer plugin or a few lines in your child theme. You don't need a chat plugin.
date: 2026-11-08
updated: 2026-12-12
order: 1
card: WordPress.com needs a plugin-enabled plan. Self-hosted sites can use a plugin or child theme.
logo: wordpress
---

# Add live chat to WordPress

**WordPress.com or self-hosted?** Check which version runs your site before you install anything.

## WordPress.com

Check that you have [a plugin-enabled plan with hosting features activated](https://wordpress.com/support/code/). Then use the [plugin instructions](#use-a-header-and-footer-plugin).

## Self-hosted WordPress

Use a [header and footer plugin](#use-a-header-and-footer-plugin) or [your child theme](#use-your-child-theme). Pick one method so you load the chat only once.

## Get your tag

It's in the Dinghy operator app, under Settings > Install.

```html
<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>
```

Then add your site under Allowed sites in Settings > Install, like `https://www.example.com`. If people also visit without `www`, add that too.

## Use a header and footer plugin

If you already have a plugin that adds code to your header and footer, like WPCode, use it. If not, install one from Plugins > Add New.

1. Open the plugin's header and footer settings.
2. Paste the Dinghy tag in the footer box, the one that prints before `</body>`.
3. Save.

[Test the chat](#check-that-it-works). You can skip the theme edit.

## Use your child theme

If you have a child theme, add this at the end of its `functions.php`. It prints the tag in the footer of every page:

```php
add_action('wp_footer', function () {
  echo '<script src="https://chat.example.com/widget/loader.js" data-key="wk_your_public_key" async></script>';
});
```

Replace the sample script with your workspace tag. Keep the edit in the child theme so a main theme update preserves it.

## Check that it works

1. Open your site in a private window.
2. Click the chat button and send a test message.
3. Check that the message appears in your Dinghy inbox.

No button? A caching plugin may be serving the old page, so clear its cache. Still missing? Open the browser's developer console. If `loader.js` failed, the address in the tag is wrong or a Content Security Policy blocks it. If the button shows but every message says "Not sent", add the exact address you're on to Allowed sites, `www` included. [Troubleshooting](/docs/troubleshooting) has more.

## Next

- Change colors, the chat button and the words in Settings > Appearance. No code. The tag's `data-primary` and `data-accent` win over the setting. See [Add the chat to your site](/docs/add-to-your-site#change-how-it-looks).
- If your site has accounts, you can show which logged-in user is chatting. See [Show who is chatting](/docs/add-to-your-site#show-who-is-chatting).
