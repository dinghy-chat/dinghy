export type Step = [title: string, detail: string, action: string, href: string];

const drafts: Step = [
  "Start with drafts",
  "Let your agent suggest a reply and have a teammate check it before sending.",
  "Set up drafts",
  "/docs/agents#drafts-first-then-send-directly",
];

const testChat: Step = [
  "Test your first chat",
  "Open your site in a private window, send a message and reply from the inbox.",
  "Check both directions",
  "/docs/add-to-your-site#test-a-message-both-ways",
];

const reports: Step = [
  "Check your busiest hours",
  "Find conversation volume, first reply times and busy hours in Analytics.",
  "Explore Analytics",
  "/docs/operator-guide#see-how-support-is-going",
];

const campaigns: Step = [
  "Try a message on one page",
  "Choose who should see the message and when it should appear.",
  "Set up a campaign",
  "/docs/operator-guide#send-campaigns",
];

const steps: Record<string, Step> = {
  "/tools/nps-calculator": ["How did the last chat go?", "Use CSAT to measure satisfaction with a single interaction.", "Calculate CSAT", "/tools/csat-calculator"],
  "/tools/csat-calculator": ["Follow up on a low rating", "Find a reply that acknowledges the problem and gives the customer a next step.", "Browse reply templates", "/templates/customer-service-response-templates"],
  "/tools/aht-calculator": ["Plan the next shift", "Use your average handle time and expected chat volume to estimate staffing.", "Estimate staffing", "/tools/staffing-calculator"],
  "/tools/staffing-calculator": reports,
  "/tools/uptime-calculator": ["Tell customers about an outage", "Adapt a reply for a known issue and add a link to your status page.", "See technical replies", "/templates/canned-responses#bugs-and-technical-problems"],
  "/tools/mailto-link-generator": ["Write the first reply", "Start with an email template and edit it to fit the customer’s question.", "Browse email replies", "/templates/customer-service-response-templates"],
  "/tools/whatsapp-link-generator": ["Let visitors stay on your site", "See how website chat works alongside a WhatsApp link.", "See the chat widget", "/live-chat-widget"],
  "/blog/bring-your-own-ai-agent": drafts,
  "/blog/chatbot-vs-live-chat": drafts,
  "/blog/proactive-live-chat": campaigns,
  "/blog/after-hours-live-chat": ["Set your working hours", "Show visitors when you will be back in their time zone.", "Set business hours", "/docs/operator-guide#business-hours"],
  "/blog/live-chat-analytics-without-cookies": reports,
  "/blog/live-chat-blocked-in-russia": testChat,
  "/blog/live-chat-cost-small-team": ["Compare prices for your team", "Choose a team size to see the monthly price and the limits of each plan.", "Compare monthly prices", "/compare/#monthly-prices"],
  "/blog/live-chat-transcripts": ["Check what stays in a backup", "If you host Dinghy, review where backups live and when old copies expire.", "Review backups", "/docs/self-hosting#backups"],
  "/blog/move-to-your-own-server": ["Move your workspace", "Follow the export and import steps, then check the new inbox before switching traffic.", "Open the moving guide", "/docs/self-hosting#moving-a-workspace"],
  "/blog/sse-behind-cloudflare": ["Check your reverse proxy", "Compare your configuration with the example for streaming chat messages.", "See proxy settings", "/docs/self-hosting#behind-your-own-reverse-proxy"],
  "/for/ai-agents": drafts,
  "/for/ecommerce": campaigns,
  "/for/saas": ["Recognize signed-in users", "Connect each chat to the user’s account so the conversation follows them across devices.", "Set up identification", "/docs/add-to-your-site#show-who-is-chatting"],
  "/for/solo-founders": ["Catch a chat while you’re away", "Set up phone notifications and send a test message.", "Set up phone alerts", "/docs/operator-guide#phone-notifications"],
  "/guides/claude-code": ["Test the agent", "Try a conversation and check what reaches the inbox before inviting visitors.", "Test a bot", "/docs/agents#test-a-bot"],
  "/live-chat-widget": ["Add chat to your site", "Choose your platform and follow the steps to install the widget.", "Find an install guide", "/guides/"],
  "/open-source-live-chat": ["Run Dinghy on your server", "Check the server requirements and choose an installation method.", "Start self-hosting", "/docs/self-hosting#what-you-need"],
  Templates: ["Save these replies in Dinghy", "Save a reply once, then type / in a chat to insert it and edit it for your customer.", "Set up saved replies", "/docs/operator-guide#saved-replies"],
  "Free tools": reports,
  "Install guides": testChat,
  "Switch to Dinghy": ["Ready to switch widgets?", "Choose your platform and test the new chat before you remove the old one.", "Find an install guide", "/guides/"],
  Compare: ["See what moves with you", "Check which contacts, messages and replies you can bring to Dinghy.", "Find a switching guide", "/switch/"],
  "Use cases": ["Try it on your website", "Find the installation steps for the platform you use.", "Browse install guides", "/guides/"],
  "Run support": ["Answer your next chat", "Start with a saved reply and adapt it to the person asking.", "Browse templates", "/templates/"],
  "Choose a setup": ["Choose where to run Dinghy", "Compare Cloud with running the same chat on your server.", "See plans", "/pricing"],
  "Build and self-host": ["Run Dinghy on your server", "Start with the server requirements, installation and a test chat.", "Open the guide", "/docs/self-hosting"],
};

export function nextStep(path: string, category: string): Step | undefined {
  return steps[path] ?? steps[category];
}

// The overview already lists the docs. Troubleshooting ends with a support link.
export const docNext: Record<string, [label: string, href: string]> = {
  "/docs/self-hosting": ["Add chat to your site", "/docs/add-to-your-site#add-the-tag"],
  "/docs/add-to-your-site": ["Answer your first chat", "/docs/operator-guide#answer-a-chat"],
  "/docs/operator-guide": ["Find a reply to save", "/templates/"],
  "/docs/replies-by-email": ["Forward your support email", "/docs/operator-guide#support-email"],
  "/docs/agents": ["Look up the API methods", "/docs/api"],
  "/docs/campaigns": ["Send a message from your server", "/docs/outbound-messages#send-one"],
  "/docs/outbound-messages": ["Set up a campaign", "/docs/campaigns"],
  "/docs/deploy-coolify-dokploy": ["Set up backups", "/docs/self-hosting#backups"],
  "/docs/runbooks": ["Check the backup settings", "/docs/self-hosting#backups"],
  "/docs/architecture": ["See the load tests", "/docs/measurements"],
  "/docs/api": ["Connect an AI agent", "/docs/agents#connect"],
  "/docs/mcp": ["Connect an AI agent", "/docs/agents#connect"],
  "/docs/webhooks": ["Look up the API methods", "/docs/api"],
  "/docs/measurements": ["Check the server requirements", "/docs/self-hosting#what-you-need"],
};
