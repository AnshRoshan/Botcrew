// This is a capability check, not a permission request. A null result only
// means a deliberate Start can try; it does not prove consent or transcription.
type Policy = { allowsFeature(name: string): boolean };
type PolicyDocument = { permissionsPolicy?: Policy; featurePolicy?: Policy };

export const checkingDictation = () => "Checking whether dictation is available.";

export function dictationUnavailable(doc: PolicyDocument, secure: boolean, canCapture: boolean, canRecord: boolean): string | null {
  if (!secure) return "Dictation requires a secure browser connection.";
  try {
    const policy = doc.permissionsPolicy ?? doc.featurePolicy;
    if (!policy || typeof policy.allowsFeature !== "function") return "This browser cannot verify the microphone policy. You can still type a message.";
    if (!policy.allowsFeature("microphone")) return "This site's permissions policy blocks microphone dictation. You can still type a message.";
  } catch {
    return "This browser cannot verify the microphone policy. You can still type a message.";
  }
  if (!canCapture || !canRecord) return "This browser does not support microphone recording. You can still type a message.";
  return null;
}

export function browserDictationUnavailable(): string | null {
  return dictationUnavailable(document as PolicyDocument, window.isSecureContext,
    typeof navigator.mediaDevices?.getUserMedia === "function", typeof MediaRecorder === "function");
}
