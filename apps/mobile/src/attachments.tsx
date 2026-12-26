import { randomUUID } from "expo-crypto";
import { getDocumentAsync } from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { Image, type ImageSource } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { fileExtension } from "../../../packages/widget/src/compose.ts";
import { t } from "../../operator/src/text.ts";
import { type DinghyApi, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from "./api";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { MAX_IMAGE_EDGE_PX, needsShrinking } from "./image-size";
import { ImageViewer } from "./image-viewer";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";
import type { FileUpload, Message, MessageAttachment, ShownImage } from "./types";

/** The most photos or files that one pick adds. */
const PICK_MAX = 10;
const JPEG_QUALITY = 0.85;

/**
 * A photo or a file to look at before it goes to the visitor. A retry reuses its `clientId`, so the
 * server keeps one message however many times the upload is sent.
 */
type Picked = { clientId: string; label: string; size: number | null; upload: FileUpload };

function pickedMimeType(asset: ImagePicker.ImagePickerAsset): string {
  const reported = asset.mimeType?.toLowerCase();
  if (reported === "image/jpg") return "image/jpeg";
  if (reported === "image/png" || reported === "image/jpeg" || reported === "image/webp") {
    return reported;
  }
  const path = `${asset.fileName ?? ""} ${asset.uri}`.toLowerCase();
  if (/\.png(?:\?|$|\s)/.test(path)) return "image/png";
  if (/\.webp(?:\?|$|\s)/.test(path)) return "image/webp";
  return "image/jpeg";
}

function sizeLabel(bytes: number | null): string | null {
  if (bytes === null) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A photo saved again no larger than what the server keeps, so a full camera photo goes too. */
async function shrinkPhoto(uri: string, mimeType: string) {
  const limits = { maxWidth: MAX_IMAGE_EDGE_PX, maxHeight: MAX_IMAGE_EDGE_PX };
  const image = await ImageManipulator.manipulate(uri, limits).renderAsync();
  // A PNG keeps its sharp text and clear background, unless that makes it too large.
  const formats = mimeType === "image/png" ? [SaveFormat.PNG, SaveFormat.JPEG] : [SaveFormat.JPEG];
  for (const format of formats) {
    const saved = await image.saveAsync({ format, compress: JPEG_QUALITY });
    const size = new File(saved.uri).size;
    if (size <= MAX_IMAGE_BYTES) {
      return { size, upload: { uri: saved.uri, mimeType: `image/${format}` } };
    }
  }
  throw new Error(t("imageTooLarge"));
}

async function preparePhoto(asset: ImagePicker.ImagePickerAsset): Promise<Picked> {
  const size = asset.fileSize ?? null;
  const mimeType = pickedMimeType(asset);
  const photo = needsShrinking(asset, size)
    ? await shrinkPhoto(asset.uri, mimeType)
    : { size, upload: { uri: asset.uri, mimeType } };
  return { clientId: randomUUID(), label: asset.fileName || t("image"), ...photo };
}

const PHOTO_OPTIONS = {
  allowsEditing: false,
  mediaTypes: ["images"],
  preferredAssetRepresentationMode:
    ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  quality: 1,
} satisfies ImagePicker.ImagePickerOptions;

async function pickPhotos(): Promise<Picked[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    ...PHOTO_OPTIONS,
    allowsMultipleSelection: true,
    orderedSelection: true,
    selectionLimit: PICK_MAX,
  });
  if (result.canceled) return [];
  // One at a time: a few decoded camera photos at once can use all of the app's memory.
  const picked: Picked[] = [];
  for (const asset of result.assets.slice(0, PICK_MAX)) picked.push(await preparePhoto(asset));
  return picked;
}

async function takePhoto(): Promise<Picked[]> {
  const { granted } = await ImagePicker.requestCameraPermissionsAsync();
  if (!granted) throw new Error(t("mobileCameraDenied"));
  const result = await ImagePicker.launchCameraAsync(PHOTO_OPTIONS);
  const photo = result.assets?.[0];
  return photo === undefined ? [] : [await preparePhoto(photo)];
}

async function pickFiles(): Promise<Picked[]> {
  const result = await getDocumentAsync({ multiple: true });
  if (result.canceled) return [];
  const picked: Picked[] = [];
  for (const { mimeType = "", name, size, uri } of result.assets.slice(0, PICK_MAX)) {
    const file = { clientId: randomUUID(), label: name };
    // An image in the phone's files goes as a photo, which the chat shows.
    if (mimeType.startsWith("image/")) {
      picked.push({ ...file, ...(await shrinkPhoto(uri, mimeType)) });
      continue;
    }
    if (fileExtension(name) === null) throw new Error(t("fileWrongType"));
    if ((size ?? 0) > MAX_FILE_BYTES) throw new Error(t("fileTooLarge"));
    const upload = { uri, mimeType: "application/octet-stream", name };
    picked.push({ ...file, size: size ?? null, upload });
  }
  return picked;
}

/**
 * The photos and files of the composer: each function opens the system's own screen, and `sheet`
 * shows what was chosen for one last look before it goes to the visitor.
 */
export function useAttachmentComposer({
  api,
  bottomInset,
  conversationId,
  isOffline,
  replyToMessageId,
  onError,
  onSent,
  palette,
}: {
  api: DinghyApi;
  bottomInset: number;
  conversationId: string;
  isOffline: boolean;
  replyToMessageId?: string | undefined;
  onError(error: unknown): void;
  onSent(message: Message): void;
  palette: Palette;
}) {
  const [picked, setPicked] = useState<Picked[]>([]);
  // What the sheet shows while it closes, after the last one went.
  const [shown, setShown] = useState<Picked[]>([]);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);

  const show = (next: Picked[]) => {
    setPicked(next);
    if (next.length > 0) setShown(next);
  };
  const open = (pick: () => Promise<Picked[]>) => async () => {
    try {
      const chosen = await pick();
      if (chosen.length === 0) return;
      setSendFailed(false);
      show(chosen);
    } catch (failure) {
      onError(failure);
    }
  };

  const send = async () => {
    if (sending || isOffline) return;
    setSending(true);
    setSendFailed(false);
    let rest = picked;
    try {
      // In order, as the visitor reads them. What went leaves the sheet, so a retry sends the rest.
      for (const { clientId, upload } of picked) {
        const quoted = rest === picked ? replyToMessageId : undefined;
        onSent(await api.upload(conversationId, clientId, upload, quoted));
        rest = rest.slice(1);
        show(rest);
      }
    } catch (failure) {
      setSendFailed(true);
      onError(failure);
    } finally {
      setSending(false);
    }
  };

  const areImages = shown.every(({ upload }) => upload.name === undefined);
  const sheet = (
    <Sheet
      visible={picked.length > 0}
      onClose={() => {
        if (!sending) show([]);
      }}
      dismissible={!sending}
      bottomInset={bottomInset}
      palette={palette}
      title={t(areImages ? "mobilePhotoPreview" : "mobileFilePreview")}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={attachmentStyles.photoSheet}
      >
        {shown.map((one) => (
          <View key={one.clientId}>
            {one.upload.name === undefined && (
              <Image
                accessibilityLabel={t("imageAlt")}
                contentFit="contain"
                source={{ uri: one.upload.uri }}
                style={[
                  attachmentStyles.pickedImage,
                  shown.length > 1 && attachmentStyles.pickedSmall,
                  { backgroundColor: palette.wash },
                ]}
              />
            )}
            <View style={attachmentStyles.photoMeta}>
              {one.upload.name !== undefined && <Icon color={palette.blue} name="file" size={20} />}
              <Text
                numberOfLines={1}
                style={[
                  attachmentStyles.photoName,
                  { color: palette.ink, fontFamily: fonts.medium },
                ]}
              >
                {one.label}
              </Text>
              <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 12 }}>
                {sizeLabel(one.size)}
              </Text>
              {shown.length > 1 && (
                <Pressable
                  accessibilityLabel={t("mobileRemoveAttachment", { name: one.label })}
                  accessibilityRole="button"
                  disabled={sending}
                  hitSlop={8}
                  onPress={() => show(picked.filter(({ clientId }) => clientId !== one.clientId))}
                >
                  <Icon color={palette.sub} name="x" size={18} />
                </Pressable>
              )}
            </View>
          </View>
        ))}
        {(isOffline || sendFailed) && (
          <Text
            accessibilityRole="alert"
            style={[attachmentStyles.sendError, { color: palette.sub, fontFamily: fonts.body }]}
          >
            {t(isOffline ? "mobileOfflinePhotoHint" : "mobilePhotoSendFailed")}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: sending || isOffline, busy: sending }}
          disabled={sending || isOffline}
          onPress={() => void send()}
          style={({ pressed }) => [
            attachmentStyles.sendButton,
            {
              backgroundColor: palette.blue,
              opacity: sending || isOffline ? 0.5 : pressed ? 0.72 : 1,
            },
          ]}
        >
          <Text
            style={[
              attachmentStyles.sendText,
              { color: palette.onBlue, fontFamily: fonts.semibold },
            ]}
          >
            {sending
              ? t("fileSending")
              : sendFailed
                ? t("mobileRetry")
                : shown.length > 1
                  ? t("mobileSendMany", { count: shown.length })
                  : t("outboundSend")}
          </Text>
        </Pressable>
      </ScrollView>
    </Sheet>
  );
  return {
    pickPhotos: open(pickPhotos),
    takePhoto: open(takePhoto),
    pickFiles: open(pickFiles),
    sheet,
  };
}

/**
 * An image of a message by its signed address, which changes with every load. The key stays, so the
 * phone downloads the image once.
 */
const messageImage = (messageId: string, url: string): ImageSource => ({
  uri: url,
  cacheKey: `message-${messageId}`,
});

/** As `messageImage`, for the thread, which draws the small copy when there is one. */
export const messagePreview = (messageId: string, { url, previewUrl }: ShownImage): ImageSource =>
  previewUrl === undefined
    ? messageImage(messageId, url)
    : { uri: previewUrl, cacheKey: `message-${messageId}-small` };

type VisibleAttachment = Exclude<MessageAttachment, null>;

/** The share sheet has Save Image for the photos, but only for a file on the phone. */
async function shareImage(url: string): Promise<boolean> {
  try {
    const file = await File.downloadFileAsync(url, Paths.cache, { idempotent: true });
    await Sharing.shareAsync(file.uri, { mimeType: file.type });
    return true;
  } catch {
    return false;
  }
}

/** The shape an image shows in: its own, unless it is very wide or very tall. */
export function imageRatio({ width, height }: { width: number; height: number }): number {
  const ratio = width > 0 && height > 0 ? width / height : 1;
  return Math.min(1.8, Math.max(0.65, ratio));
}

export function MessageAttachmentView({
  attachment,
  fromVisitor,
  messageId,
  onLongPress,
  onReload,
  palette,
}: {
  attachment: VisibleAttachment;
  fromVisitor: boolean;
  messageId: string;
  onLongPress(): void;
  onReload(): void | Promise<void>;
  palette: Palette;
}) {
  const [viewing, setViewing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const sideStyle = fromVisitor ? attachmentStyles.incoming : attachmentStyles.outgoing;

  if (attachment.removed) {
    return (
      <View
        style={[attachmentStyles.attachmentBubble, sideStyle, { backgroundColor: palette.wash }]}
      >
        <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 14 }}>
          {t(attachment.type === "image" ? "imageRemoved" : "fileRemoved")}
        </Text>
      </View>
    );
  }

  if (attachment.type === "file") {
    return (
      <Pressable
        accessibilityLabel={t("mobileOpenFile", { name: attachment.name })}
        accessibilityRole="link"
        delayLongPress={300}
        onLongPress={onLongPress}
        onPress={() => void Linking.openURL(attachment.url).catch(() => onReload())}
        style={({ pressed }) => [
          attachmentStyles.attachmentBubble,
          attachmentStyles.file,
          sideStyle,
          { backgroundColor: palette.wash, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Icon color={palette.blue} name="file" size={22} />
        <View style={attachmentStyles.fileCopy}>
          <Text
            numberOfLines={2}
            style={{ color: palette.ink, fontFamily: fonts.medium, fontSize: 14 }}
          >
            {attachment.name}
          </Text>
          <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 11 }}>
            {sizeLabel(attachment.size)}
          </Text>
        </View>
      </Pressable>
    );
  }

  const didFail = failedUrl === attachment.url;
  if (didFail) {
    return (
      <View
        style={[attachmentStyles.attachmentBubble, sideStyle, { backgroundColor: palette.wash }]}
      >
        <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 13 }}>
          {t("mobileAttachmentLoadFailed")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setFailedUrl(null);
            void onReload();
          }}
          style={attachmentStyles.reloadButton}
        >
          <Text style={{ color: palette.blue, fontFamily: fonts.semibold, fontSize: 13 }}>
            {t("mobileReloadAttachment")}
          </Text>
        </Pressable>
      </View>
    );
  }

  const preview = messagePreview(messageId, attachment);
  const share = async () => {
    setSharing(true);
    const shared = await shareImage(attachment.url);
    setSharing(false);
    if (shared) return;
    // The signed address may have expired: fetch a new one for the next try.
    Alert.alert(t("imageSaveFailed"));
    void onReload();
  };
  return (
    <>
      <Pressable
        accessibilityLabel={t("imageView")}
        accessibilityRole="imagebutton"
        delayLongPress={300}
        onLongPress={onLongPress}
        onPress={() => setViewing(true)}
        style={[attachmentStyles.imageButton, sideStyle, { backgroundColor: palette.wash }]}
      >
        <Image
          accessibilityLabel={t("imageAlt")}
          onError={() => setFailedUrl(attachment.url)}
          source={preview}
          style={[attachmentStyles.messageImage, { aspectRatio: imageRatio(attachment) }]}
        />
      </Pressable>
      {viewing && (
        <ImageViewer
          isSharing={sharing}
          onClose={() => setViewing(false)}
          onError={() => {
            setViewing(false);
            setFailedUrl(attachment.url);
          }}
          onShare={() => void share()}
          placeholder={preview}
          source={messageImage(messageId, attachment.url)}
        />
      )}
    </>
  );
}

const attachmentStyles = StyleSheet.create({
  photoSheet: { paddingHorizontal: 20, paddingBottom: 8 },
  pickedImage: { width: "100%", height: 330, borderRadius: 15 },
  pickedSmall: { height: 170 },
  photoMeta: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 11 },
  photoName: { flex: 1, fontSize: 13 },
  sendError: { fontSize: 13, lineHeight: 18, marginBottom: 10 },
  sendButton: {
    minHeight: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  sendText: { fontSize: 15 },
  attachmentBubble: {
    maxWidth: "88%",
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 11,
  },
  incoming: {
    alignSelf: "flex-start",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomRightRadius: 16,
    borderBottomLeftRadius: 4,
  },
  outgoing: {
    alignSelf: "flex-end",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 4,
  },
  file: { minWidth: 210, flexDirection: "row", alignItems: "center", gap: 10 },
  fileCopy: { flex: 1, gap: 2 },
  reloadButton: { alignSelf: "flex-start", minHeight: 40, justifyContent: "center", marginTop: 2 },
  imageButton: { width: 248, overflow: "hidden", marginBottom: 11 },
  messageImage: { width: "100%" },
});
