import {
    ChatInputCommandInteraction,
    PermissionFlagsBits,
    MessageFlags,
} from "discord.js";

import {
    createBasicCanvasView,
    createBasicColourView,
} from "../ui/canvas/basic.js";
import { createAdvanceCanvasView } from "../ui/canvas/advance.js";
import { checkVote, createCanvasEmbed } from "../utils.js";

import {
    incrementCanvasCount,
    applyPixelUpdate,
    recordCanvas,
    getUserColour,
} from "../../database.js";

import { createCanvas, loadImage } from "@napi-rs/canvas";

export async function recreateCommandExecute(
    interaction: ChatInputCommandInteraction,
) {
    // ---------- Permission Check ----------
    if (interaction.inGuild()) {
        const channel = interaction.channel;
        if (!channel) return;

        const permissions = channel.permissionsFor(interaction.client.user!);

        if (
            !permissions?.has([
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.EmbedLinks,
            ])
        ) {
            return interaction.reply({
                content: "I don't have permission to send messages here.",
                flags: MessageFlags.Ephemeral,
            });
        }
    }

    // ---------- Options ----------
    const attachment = interaction.options.getAttachment("image", true);
    const size = interaction.options.getInteger("size") || 5;
    const enableTools = interaction.options.getBoolean("enable_tools") ?? true;

    if (!attachment.contentType?.startsWith("image/")) {
        return interaction.reply({
            content: "That file isn't an image. Please upload a picture.",
            flags: MessageFlags.Ephemeral,
        });
    }

    // ---------- Voting Requirement ----------
    const hasVoted = await checkVote(interaction);
    if (!hasVoted) return;

    try {
        // ---------- Fetch Image Manually (more reliable) ----------
        const response = await fetch(attachment.url);

        if (!response.ok) {
            throw new Error(`Failed to fetch image: ${response.status}`);
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        const img = await loadImage(buffer);

        // ---------- Canvas Setup ----------
        const canvas = createCanvas(size, size);
        const ctx = canvas.getContext("2d");

        // Prevent alpha blending artifacts
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, size, size);

        // Deterministic smoothing (non-nearest scaling)
        ctx.imageSmoothingEnabled = true;

        ctx.drawImage(img, 0, 0, size, size);

        // ---------- Extract RGB Data ----------
        const imageData = ctx.getImageData(0, 0, size, size).data;

        let key = "";

        for (let i = 0; i < imageData.length; i += 4) {
            const r = imageData[i]!.toString(16).padStart(2, "0");
            const g = imageData[i + 1]!.toString(16).padStart(2, "0");
            const b = imageData[i + 2]!.toString(16).padStart(2, "0");
            key += `${r}${g}${b}`;
        }

        // ---------- UI Creation ----------
        const isAdvance = size > 5;
        const embed = await createCanvasEmbed(key, isAdvance);
        const defaultHex = await getUserColour(interaction.user.id);

        if (!isAdvance) {
            await interaction.reply({
                content: `${interaction.user} has created a canvas.`,
                embeds: [embed],
                components: createBasicCanvasView(),
                withResponse: true,
            });

            const message = await interaction.fetchReply();

            await interaction.followUp({
                content: "Pick a colour!",
                components: await createBasicColourView(defaultHex),
            });

            await applyPixelUpdate(message.id, [], interaction.user.id, key);
            await recordCanvas(
                message.id,
                interaction.channelId!,
                interaction.guildId,
                interaction.user.id,
            );
            await incrementCanvasCount();
        } else {
            await interaction.reply({
                content: `${interaction.user} has created a canvas.`,
                embeds: [embed],
                components: await createAdvanceCanvasView(
                    size,
                    1,
                    1,
                    defaultHex,
                    undefined,
                    enableTools,
                ),
            });

            const message = await interaction.fetchReply();

            await applyPixelUpdate(message.id, [], interaction.user.id, key);
            await recordCanvas(
                message.id,
                interaction.channelId!,
                interaction.guildId,
                interaction.user.id,
            );
            await incrementCanvasCount();
        }
    } catch (error) {
        console.error("Image processing error:", error);

        await interaction.editReply({
            content: "Something went wrong while processing your image.",
        });
    }
}
