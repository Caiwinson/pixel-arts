import {
    ActionRowBuilder,
    ApplicationIntegrationType,
    ButtonBuilder,
    ButtonInteraction,
    Client,
    ButtonStyle,
    ChatInputCommandInteraction,
    ContainerBuilder,
    InteractionContextType,
    MessageFlags,
    SectionBuilder,
    SeparatorBuilder,
    SlashCommandBuilder,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from "discord.js";

import { EMBED_COLOUR } from "../../constants.js";
import {
    countGallery,
    deleteCanvas,
    getLatestCanvasKey,
    listGallery,
    type GalleryRow,
    type GalleryScope,
} from "../../database.js";
import { createCanvasEmbed } from "../utils.js";

const PAGE_SIZE = 10;

/** Button scope codes: "g" = this guild's canvases, "u" = the user's own canvases (DM). */
type ScopeCode = "g" | "u";

export const galleryCommandData = new SlashCommandBuilder()
    .setName("gallery")
    .setDescription("Browse canvases made in this server, or your own in DMs")
    .setContexts(
        InteractionContextType.Guild,
        InteractionContextType.BotDM,
        InteractionContextType.PrivateChannel,
    )
    .setIntegrationTypes(
        ApplicationIntegrationType.GuildInstall,
        ApplicationIntegrationType.UserInstall,
    );

/** Thumbnail URL for a canvas's current state, using the same image rules as the canvas embed. */
async function thumbnailUrl(messageId: string): Promise<string | undefined> {
    const key = await getLatestCanvasKey(messageId);
    if (!key) return undefined;
    try {
        const embed = await createCanvasEmbed(key);
        return embed.data.image?.url;
    } catch (err) {
        console.error(`Gallery thumbnail failed for ${messageId}:`, err);
        return undefined; // show the row without an image
    }
}

/**
 * Drops canvases whose message (or channel) was deleted, and removes them from the
 * gallery. Other fetch errors, like lost channel access, keep the canvas.
 */
async function dropDeletedCanvases(
    client: Client,
    rows: GalleryRow[],
): Promise<GalleryRow[]> {
    const alive = await Promise.all(
        rows.map(async (row) => {
            try {
                const channel = await client.channels.fetch(row.channel_id);
                if (!channel || !("messages" in channel)) return true;
                await channel.messages.fetch(row.message_id);
                return true;
            } catch (err: any) {
                // 10008 Unknown Message, 10003 Unknown Channel
                if (err?.code === 10008 || err?.code === 10003) {
                    await deleteCanvas(row.message_id);
                    return false;
                }
                return true;
            }
        }),
    );
    return rows.filter((_, i) => alive[i]);
}

/** Capitalises the first letter of each word, e.g. "my server" → "My Server". */
function titleCase(text: string): string {
    return text.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

function jumpLink(row: GalleryRow): string {
    return `https://discord.com/channels/${row.guild_id ?? "@me"}/${row.channel_id}/${row.message_id}`;
}

async function buildGalleryView(
    scope: GalleryScope,
    scopeCode: ScopeCode,
    requestedPage: number,
    guildName: string | null,
    client: Client,
): Promise<ContainerBuilder> {
    const total = await countGallery(scope);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(requestedPage, 0), pageCount - 1);

    const listed = total === 0 ? [] : await listGallery(scope, page, PAGE_SIZE);
    const rows = await dropDeletedCanvases(client, listed);

    const title =
        scope.kind === "guild"
            ? `${titleCase(guildName ?? "Server")} Gallery`
            : "My Gallery";
    const heading = new TextDisplayBuilder().setContent(
        `## ${title}${rows.length === 0 ? "\nNo canvases yet. Use `/create` to make one!" : ""}`,
    );

    const container = new ContainerBuilder()
        .setAccentColor(EMBED_COLOUR)
        .addTextDisplayComponents(heading);

    // Look up all thumbnails at once; large canvases write an image hash to the DB
    const thumbnails = await Promise.all(
        rows.map((row) => thumbnailUrl(row.message_id)),
    );

    for (const [i, row] of rows.entries()) {
        const link = `[Open canvas](${jumpLink(row)})`;
        const text = new TextDisplayBuilder().setContent(
            scope.kind === "guild" ? `<@${row.creator_id}>\n${link}` : link,
        );
        const thumbnail = thumbnails[i];
        if (thumbnail) {
            container.addSectionComponents(
                new SectionBuilder()
                    .addTextDisplayComponents(text)
                    .setThumbnailAccessory(
                        new ThumbnailBuilder().setURL(thumbnail),
                    ),
            );
        } else {
            container.addTextDisplayComponents(text);
        }
    }

    const prev = new ButtonBuilder()
        .setCustomId(`gal:${scopeCode}:${page - 1}`)
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 0);
    const next = new ButtonBuilder()
        .setCustomId(`gal:${scopeCode}:${page + 1}`)
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= pageCount - 1);

    return container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `Page ${page + 1} of ${pageCount} · ${total} canvas${total === 1 ? "" : "es"}`,
            ),
        )
        .addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().addComponents(prev, next),
        );
}

export async function galleryCommandExecute(
    interaction: ChatInputCommandInteraction,
) {
    // Guild galleries are public: the reply is not ephemeral. DM galleries are already private.
    const guildId = interaction.guildId;
    const scope: GalleryScope = guildId
        ? { kind: "guild", guildId }
        : { kind: "user", userId: interaction.user.id };
    const scopeCode: ScopeCode = guildId ? "g" : "u";

    const view = await buildGalleryView(
        scope,
        scopeCode,
        0,
        interaction.guild?.name ?? null,
        interaction.client,
    );

    await interaction.reply({
        components: [view],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }, // authors are shown as mentions; don't ping them
    });
}

export async function galleryPageExecute(interaction: ButtonInteraction) {
    // customId: gal:<g|u>:<page>. The scope comes from where the click happened, not the ID.
    const [, code, pageText] = interaction.customId.split(":");
    const page = Number(pageText);
    if (!Number.isInteger(page)) return;

    const scope: GalleryScope =
        interaction.guildId && code === "g"
            ? { kind: "guild", guildId: interaction.guildId }
            : { kind: "user", userId: interaction.user.id };
    const scopeCode: ScopeCode = scope.kind === "guild" ? "g" : "u";

    // Queries can exceed Discord's 3s window, so acknowledge first
    await interaction.deferUpdate();

    const view = await buildGalleryView(
        scope,
        scopeCode,
        page,
        interaction.guild?.name ?? null,
        interaction.client,
    );
    await interaction.editReply({
        components: [view],
        allowedMentions: { parse: [] },
    });
}
