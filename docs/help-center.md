# Help center

Write your help articles once. People read them on a public website and in the chat, and AI agents read them too. The help center comes with every plan and with every self-hosted server.

- [Start a help center](#start-a-help-center)
- [Connect your own domain](#your-own-domain), such as `help.acme.com`, or use [a folder of your site](#a-folder-of-your-site), such as `acme.com/help`
- [Move from Crisp, Intercom or Zendesk](#move-from-another-tool) without losing your links

## Start a help center

You need to be an owner or admin.

1. Open **Settings > Help center** and select **New article**. Write the text in Markdown with the toolbar, and read the preview beside it. Drop or paste an image into the text to add it, up to 5 MB each.
2. Turn **Published** off if you want to keep a draft that only your team sees.
3. In the **Settings** tab, check the **Name** and the **Name in the address**.
4. Turn on **Public help center**. The page shows its address.

Until step 4, people read published articles in the chat only. A public help center has no password: everyone with the address can read it. To keep it out of Google while you work on it, turn off **Show in search engines**.

If the chat is on, readers can open it from any page.

### Design

The **Design** tab changes how the public pages look. The preview beside the form shows your own pages with each change, on a computer and on a phone. Readers see nothing until you select **Save**.

Start with a template. You can switch at any time, and your articles and addresses stay the same.

- **Spotlight** has a large search over one card for each category.
- **Guide** keeps your categories beside every page, as documentation does. It fits a help center with many articles.
- **Cover** puts a photo behind the search. Your popular articles show below it, each with its first image.

Then change what you want:

- **Main color.** It starts as the main color of your chat. Dinghy makes a color lighter or darker where text would be hard to read on it.
- **Theme.** Light, dark, or **Auto**, which follows each reader's device.
- **Header.** Your color, a plain one, or a photo of up to 5 MB. Guide has no photo.
- **Font** and **Corners.** The fonts come from your Dinghy server, so no reader's browser asks another company for them. Letters that a font does not have, such as Arabic or Japanese ones, use the font of the reader's device.
- **Text and links.** The headline, up to 4 searches to try (not in Guide), 5 header links, 1 header button and 8 footer links. Each language can have its own. A language without links shows those of your main language.
- **Category icons** (not in Cover) and up to 6 **Popular articles** on the home page.

The logo is your workspace's, from **Settings > Workspace**. The pages take no CSS or scripts of your own.

### Categories

Select **New category** to group your articles. A category can hold sections, and its menu moves it up or down. An article's own menu moves it in its category. An article without a category shows on the home page.

### Languages

Each article has a language. Open an article and select **Add a language** to write its translation. The reader can then switch between them, and Google can show each reader the right one. The home page of each language lists the articles written in it, so nobody lands on a page they cannot read. Dinghy does not translate for you.

### Write what people look for

- **Failed searches** lists what people searched for in the last 90 days and found no article for. **Write article** starts one with those words as its title.
- In a conversation, open the menu of a good reply and select **Save as help article**. Dinghy saves it as a draft. Remove the visitor's details before you publish it.
- Readers answer "Did this answer your question?" under each article. The article list shows how many said yes.
- In the message box, the saved replies button also finds published articles and inserts a link.

### Limits

A workspace holds up to 2,000 articles, counting each translation, and 500 categories and sections. A title has up to 300 characters and a text up to 200,000. On Dinghy Cloud, images count toward the workspace's storage.

## Your address

On Dinghy Cloud and on your own server, a help center starts at an address of Dinghy's, which its **Settings** tab shows. Use a domain or a folder of your own before you share links. The links are then yours: if you ever leave Dinghy, you can point the same addresses at your next help center.

An article's address never changes after it is public, even when you change its title. If you type an old title or leave out the last slash, the page forwards to the right address.

### Your own domain

1. In **Settings > Help center > Settings**, enter a domain such as `help.acme.com` and select **Add domain**.
2. Add the **TXT** record that Dinghy shows where you manage your domain's DNS. It proves that the domain is yours, and readers notice nothing.
3. Select **Check record**. A new record can take up to an hour to show.
4. Dinghy then shows the **CNAME** record, which sends readers to your new help center. On Cloudflare, set it to **DNS only**.
5. Select **Check record** again. Dinghy opens the domain and says when it shows your help center.

If the domain shows your old help center now, follow the steps to [move from another tool](#move-from-another-tool) instead. The CNAME record is the last of them.

Dinghy gets the HTTPS certificate on the first visit. Once the domain is verified, the Dinghy address forwards to it, and search engines see only your domain.

A CNAME record cannot sit on a bare domain such as `acme.com`, so use a subdomain.

On your own server, the bundled Caddy gets the certificates. Behind another proxy, see [your own server](#your-own-server).

### A folder of your site

Use this when the help center must be at an address such as `acme.com/help`. Your website passes that folder on to Dinghy, so you need to be able to change its server or its hosting rules.

1. In **Settings > Help center > Settings**, find the address of your help center on Dinghy, under **Address of the folder**.
2. Add a rule to your site that passes `/help/` on to that address. Keep the rest of the path, and send Dinghy's host name, not yours.
3. Enter `https://acme.com/help` and select **Save**. All links and the sitemap now use it.
4. If `https://acme.com` is not in **Settings > Install > Allowed sites**, add it. The chat then works on the help center too.

With nginx, for a help center at `https://chat.example.com/help/acme`:

```nginx
location = /help { return 301 /help/; }
location /help/ {
    proxy_pass https://chat.example.com/help/acme/;
    proxy_set_header Host chat.example.com;
    proxy_ssl_server_name on;
}
```

With Next.js, in `next.config.js`:

```js
module.exports = {
  trailingSlash: true,
  async rewrites() {
    const helpCenter = "https://chat.example.com/help/acme";
    return [
      { source: "/help/", destination: `${helpCenter}/` },
      { source: "/help/:path*/", destination: `${helpCenter}/:path*/` },
      { source: "/help/:file*", destination: `${helpCenter}/:file*` },
    ];
  },
};
```

Add the folder's sitemap, `https://acme.com/help/sitemap.xml`, to your site's `robots.txt`, because search engines read `robots.txt` only at the top of a domain. Dinghy sees every reader at your site's address, so they share 1 limit of 300 pages a minute. A folder or a domain, not both: saving one removes the other.

## Move from another tool

Dinghy imports a help center from Crisp, Intercom and Zendesk: articles, categories, languages, images and the address of each page. Your old help center stays as it is while you prepare the move.

**What decides your links is who owns the address.** Look at the address of your help center now:

| Your help center is on | What to do |
|---|---|
| Your own domain, such as `help.acme.com` | Import it and compare the pages. Then change 1 DNS record. The addresses stay the same |
| A folder of your site, such as `acme.com/help` | Import it and compare the pages. Then change [your site's rule for the folder](#if-it-is-in-a-folder-of-your-site). The addresses stay the same |
| The tool's domain, such as `acme.crisp.help`, `intercom.help/acme` or `acme.zendesk.com/hc` | [Move to your own domain first](#if-the-address-belongs-to-the-tool), while you still use the old tool |

### Import it

Open **Settings > Import**, choose the tool and enter its key. **Check** says which help center it found. Keep **Help center** selected and start the import. You can run it again later: Dinghy brings what is new, and leaves the articles that you edited or deleted here as they are. A draft that you move to another folder in Crisp comes in a second time, because Crisp gives it a new ID and it has no address yet.

Everyone can read an article that you publish on Dinghy. If your help center asks for a password or an account now, its articles come in as drafts, and you decide which ones to publish. Intercom does not say who can read an article, so Dinghy opens its public page. If that page does not show all of the article's words, links and images, it comes in as a draft too. Dinghy checks each language on its own.

An import never takes a public article away. If one is now a draft in the old tool, or Dinghy cannot confirm that everyone can read it there, it stays as it is here and the import names it.

The import lists what it left out, such as an article over 200,000 characters or with no text.

### If the domain is yours

Your addresses stay the same. **Move from your old tool** in **Settings > Help center** shows these steps and your progress:

1. **Compare the pages.** Dinghy opens each old page and compares it with the new one: the title, headings, text, images, links and language. Fix what the report lists, then select **Check again**.
2. **Publish your help center** and look at your articles at the Dinghy address. Readers still see the old help center, and search engines cannot list the new one yet.
3. **Prove that the domain is yours** with the TXT record. Your old help center stays online. The Dinghy address now forwards to your domain, so finish looking at your articles before this step.
4. **Point the domain to Dinghy.** Write down the current DNS record, then replace it with the CNAME record. Select **Check record** until Dinghy says that the domain shows this help center.

To go back, restore the old DNS record. This works only while the old tool still has your domain in its settings, so leave them as they are and keep the old help center for a few weeks. Zendesk can remove a domain from its settings after the DNS record leaves it. Add the domain there again if you go back.

### If it is in a folder of your site

Your DNS stays as it is. **Move from your old tool** shows these steps:

1. **Compare the pages**, as above.
2. **Publish your help center** and look at it at the Dinghy address. Search engines cannot list it there yet.
3. **Save the folder**, such as `https://acme.com/help`, in **Settings > Help center > Settings**.
4. **Change the rule of your site**, so the folder passes on to Dinghy in place of the old tool. [How to set up a folder](#a-folder-of-your-site) has examples. Keep the old rule to go back.

### If the address belongs to the tool

**Move to your own domain before you leave.** An address such as `acme.crisp.help` belongs to Crisp. If you cancel first, your old links can stop working and you can lose your Google traffic. While your account is active, the tool can forward each old link to your own domain. Google then moves its results to your domain.

1. Choose a domain of yours, such as `help.acme.com`, and add it in **Settings > Help center > Settings**.
2. Connect the same domain in your old tool. Here is how in [Crisp](https://help.crisp.chat/en/article/how-to-setup-a-custom-domain-for-the-knowledge-base-1fkjw73/), [Intercom](https://www.intercom.com/help/en/articles/1039696-set-up-a-custom-domain-for-your-help-center) and [Zendesk](https://support.zendesk.com/hc/en-us/articles/4408838571930-Host-mapping-Changing-the-URL-of-your-help-center). Select **Check again** in Dinghy: the report says how many old addresses forward, and lists the ones that do not.
3. Wait until your articles show in Google under the new domain. Search for `site:help.acme.com`. This can take a few weeks.
4. Follow the steps for [a domain that is yours](#if-the-domain-is-yours).
5. Select **Check again** after the switch, and once more a few days later. A tool can stop its forwards when the domain leaves it. If it does, those old links end, and Google knows your new addresses from step 3.
6. Keep the old account active for a year if you can. The forwards end when the tool stops them, and [Google asks to keep them for at least a year](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes).

### What stays and what changes

- Each page keeps its address, title, description, text and images. Dinghy also brings the redirects you made in Crisp. It cannot read the ones made in Intercom or Zendesk, so open those yourself after the switch.
- If the old tool does not give an article's address, the article gets a new one. The report counts these.
- The design does not come along. Choose a [template](#design) and your colors in Dinghy. Colored text, custom HTML and scripts stay behind too.
- Files that an article links to, such as a PDF, stay at the old tool. The import lists those articles, so you can host the files before you leave.
- Nobody can promise your exact rankings. Google decides, and a new design can move them. Dinghy keeps each address that the old tool gives and copies the text and images. Its report shows which pages differ.

## For AI agents and search engines

Every public help center has these, with no setup:

| Address | What it gives |
|---|---|
| `/sitemap.xml` | Every public page with its languages and the date of its last change |
| `/llms.txt` | A list of the articles for AI agents. Each language has its own, such as `/fr/llms.txt` |
| An article's address with `.md` in place of the last slash | The article in Markdown |
| An article's or a home page's own address, asked for with `Accept: text/markdown` | The article, or the list of articles, in Markdown. Browsers and search engines get the page |
| `/mcp` | An MCP server with 3 tools: `search_articles`, `read_article` and `list_articles`. It needs no login and reads public articles only |

Each article also tells search engines its title, its language, your team's name, and when it was published and last changed.

Your own agent can also write drafts. Over Dinghy's [team MCP server](mcp.md#mcp), `draft_help_article` saves an article or a translation as a draft. An owner or admin publishes it.

### Pictures for shared links

When someone shares a link to your help center in a chat or on a social network, a picture shows with it. Dinghy draws one for each article, category and home page, with its title, your logo and name, and shapes in your color. Each page has its own shapes. The picture changes when you change the title, the logo, the color or the font.

The pictures can write the letters of languages such as English, French, German, Polish, Turkish and Vietnamese. A page with a title in other letters, such as Japanese or Russian ones, shows your logo instead.

## Your own server

Without a setting, a help center is at `PUBLIC_URL/help/<name>`, and each team can connect a domain of its own.

- **The bundled Caddy** gets a certificate for a team's domain when its first visitor comes. It asks Dinghy first, so it never gets one for a domain that no team has proved.
- **Your own proxy** must pass the team's domain to the app with its `Host` header, and have a certificate for it. In Caddy, use on-demand TLS with this check:

```text
{
  on_demand_tls {
    ask http://127.0.0.1:3000/v1/help/tls-check
  }
}
https:// {
  tls {
    on_demand
  }
  reverse_proxy 127.0.0.1:3000 {
    lb_try_duration 25s
  }
}
```

- **`HELP_DOMAIN`** is optional. Set it to a domain such as `help.example.com` with a DNS record for `*.help.example.com`, and each help center gets an address such as `acme.help.example.com`.
