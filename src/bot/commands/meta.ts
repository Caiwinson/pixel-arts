import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    SectionBuilder,
    SeparatorBuilder,
    SlashCommandBuilder,
    ChatInputCommandInteraction,
    TextDisplayBuilder,
    ThumbnailBuilder,
    MessageFlags,
} from "discord.js";
import { DOMAIN_URL, EMBED_COLOUR } from "../../constants.js";
import { createVoteView } from "../ui/canvas/meta.js";

// ---- /help ----

export const helpCommandData = new SlashCommandBuilder()
    .setName("help")
    .setDescription("Learn how to use Pixel Arts");

export async function helpCommandExecute(
    interaction: ChatInputCommandInteraction,
) {
    const sections: [string, string][] = [
        [
            "🖼️ /create canvas",
            "Start a new pixel art canvas. Choose a size (5×5 up to 25×25) and an optional base colour.",
        ],
        [
            "🔄 /create image",
            "Upload any image and convert it into an editable pixel art canvas.",
        ],
        [
            "🎨 Placing Pixels",
            "On a **5×5** canvas, click the grid buttons directly.\n" +
                "On larger canvases, use the **X / Y selectors** then hit **Place Pixel**.",
        ],
        [
            "🛠️ Advanced Tools",
            "Use the **Tool** menu to access Line, Rectangle, Outline, Bucket Fill, and Replace Colour tools.",
        ],
        [
            "⏪ Undo",
            "Undo your last pixel placement (up to 3 times per minute).",
        ],
        [
            "📼 Timelapse",
            "Close a canvas and press **Timelapse** to generate a speed-adjustable replay video.",
        ],
        [
            "⭐ Vote-only features",
            "Custom colours, 20×25 canvases, and `/create image` require a vote on Top.gg. Use **/vote** to unlock them.",
        ],
    ];

    const container = new ContainerBuilder()
        .setAccentColor(EMBED_COLOUR)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        "## Pixel Arts — Help",
                    ),
                )
                .setThumbnailAccessory(
                    new ThumbnailBuilder().setURL(`${DOMAIN_URL}/static/icon.png`),
                ),
        )
        .addSeparatorComponents(new SeparatorBuilder());

    for (const [name, value] of sections) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`**${name}**\n${value}`),
        );
    }

    container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `**🔗 Links**\n[Website](${DOMAIN_URL}) • [Support Server](https://discord.gg/ErBJ7JTUYe) • [Top.gg](https://top.gg/bot/1008692736720908318)`,
            ),
        );

    await interaction.reply({
        components: [container],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
}

// ---- /vote ----

export const voteCommandData = new SlashCommandBuilder()
    .setName("vote")
    .setDescription("Vote for Pixel Arts on Top.gg to unlock premium features");

export async function voteCommandExecute(
    interaction: ChatInputCommandInteraction,
) {
    await interaction.reply({
        components: createVoteView(
            "Vote for Pixel Arts!",
            "Voting unlocks **custom colours**, **large canvases** (20×20 & 25×25), and **/create image**.\n\n" +
                "Your vote lasts **12 hours** — thank you for the support! 🙏",
        ),
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
}

// ---- /invite ----

export const inviteCommandData = new SlashCommandBuilder()
    .setName("invite")
    .setDescription("Get the invite link to add Pixel Arts to your server");

export async function inviteCommandExecute(
    interaction: ChatInputCommandInteraction,
) {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setLabel("Invite Bot")
            .setStyle(ButtonStyle.Link)
            .setURL("https://top.gg/bot/1008692736720908318/invite")
            .setEmoji("🤖"),
        new ButtonBuilder()
            .setLabel("Support Server")
            .setStyle(ButtonStyle.Link)
            .setURL("https://discord.gg/ErBJ7JTUYe")
            .setEmoji("💬"),
    );

    const container = new ContainerBuilder()
        .setAccentColor(EMBED_COLOUR)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        "## Invite Pixel Arts\nAdd Pixel Arts to your server and start creating collaborative pixel art with your friends!",
                    ),
                )
                .setThumbnailAccessory(
                    new ThumbnailBuilder().setURL(`${DOMAIN_URL}/static/icon.png`),
                ),
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addActionRowComponents(row);

    await interaction.reply({
        components: [container],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
}
