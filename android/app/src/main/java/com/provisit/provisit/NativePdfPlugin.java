package com.provisit.provisit;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.util.Locale;

@CapacitorPlugin(name = "NativePdf")
public class NativePdfPlugin extends Plugin {
    @PluginMethod
    public void savePdf(PluginCall call) {
        String filename = call.getString("filename");
        String base64 = call.getString("data");

        if (filename == null || base64 == null || base64.isEmpty()) {
            call.reject("Le fichier PDF est vide ou son nom est manquant.");
            return;
        }

        if (!filename.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
            filename += ".pdf";
        }

        byte[] bytes;
        try {
            bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Les données du fichier PDF sont invalides.", error);
            return;
        }

        // Android 9 et versions antérieures : laisser le sélecteur système
        // enregistrer le PDF. Cette méthode ne nécessite pas d'accès direct
        // au stockage partagé ni de permission de stockage.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/pdf");
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            call.getData().put("filename", filename);
            call.getData().put("legacyPdfBase64",
                android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP));
            startActivityForResult(call, intent, "handleLegacyPdfSave");
            return;
        }

        Uri uri = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Graal");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            uri = getContext().getContentResolver().insert(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI, values
            );
            if (uri == null) {
                throw new IllegalStateException("Android n'a pas pu créer le fichier.");
            }

            writePdf(uri, bytes);

            ContentValues ready = new ContentValues();
            ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContext().getContentResolver().update(uri, ready, null, null);

            resolveSaved(call, filename, "Téléchargements/Graal");
        } catch (Exception error) {
            if (uri != null) {
                try {
                    getContext().getContentResolver().delete(uri, null, null);
                } catch (Exception ignored) {}
            }
            call.reject("Impossible d'enregistrer le PDF sur cet appareil : " + error.getMessage(), error);
        }
    }

    @ActivityCallback
    private void handleLegacyPdfSave(PluginCall call, ActivityResult activityResult) {
        if (call == null) return;

        if (activityResult.getResultCode() != Activity.RESULT_OK
            || activityResult.getData() == null
            || activityResult.getData().getData() == null) {
            call.reject("Enregistrement du PDF annulé.");
            return;
        }

        Uri uri = activityResult.getData().getData();
        String filename = call.getData().getString("filename");
        String base64 = call.getString("legacyPdfBase64");

        try {
            byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            writePdf(uri, bytes);
            resolveSaved(call, filename, "Emplacement choisi sur l'appareil");
        } catch (Exception error) {
            call.reject("Impossible d'enregistrer le PDF : " + error.getMessage(), error);
        }
    }

    private void writePdf(Uri uri, byte[] bytes) throws Exception {
        try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
            if (output == null) {
                throw new IllegalStateException("Impossible d'ouvrir le fichier PDF en écriture.");
            }
            output.write(bytes);
            output.flush();
        }
    }

    private void resolveSaved(PluginCall call, String filename, String location) {
        JSObject result = new JSObject();
        result.put("saved", true);
        result.put("filename", filename);
        result.put("location", location);
        call.resolve(result);
    }

    @PluginMethod
    public void saveAttachment(PluginCall call) {
        String filename = call.getString("filename", "piece-jointe");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64 = call.getString("data");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Le fichier est vide.");
            return;
        }
        filename = filename.replaceAll("[\\\\\\\\/:*?\\\"<>|\\\\r\\\\n]", "_");
        byte[] bytes;
        try {
            bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Les données du fichier sont invalides.", error);
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mimeType);
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            call.getData().put("attachmentFilename", filename);
            call.getData().put("attachmentMimeType", mimeType);
            call.getData().put("attachmentBase64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP));
            startActivityForResult(call, intent, "handleLegacyAttachmentSave");
            return;
        }
        Uri uri = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Graal");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IllegalStateException("Android n'a pas pu créer le fichier.");
            try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                if (output == null) throw new IllegalStateException("Impossible d'ouvrir le fichier.");
                output.write(bytes);
                output.flush();
            }
            ContentValues ready = new ContentValues();
            ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContext().getContentResolver().update(uri, ready, null, null);
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("filename", filename);
            result.put("location", "Téléchargements/Graal");
            call.resolve(result);
        } catch (Exception error) {
            if (uri != null) try { getContext().getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
            call.reject("Impossible d'enregistrer la pièce jointe : " + error.getMessage(), error);
        }
    }

    @ActivityCallback
    private void handleLegacyAttachmentSave(PluginCall call, ActivityResult activityResult) {
        if (call == null) return;
        if (activityResult.getResultCode() != Activity.RESULT_OK || activityResult.getData() == null || activityResult.getData().getData() == null) {
            call.reject("Enregistrement annulé.");
            return;
        }
        try {
            Uri uri = activityResult.getData().getData();
            String filename = call.getData().getString("attachmentFilename");
            String base64 = call.getData().getString("attachmentBase64");
            byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                if (output == null) throw new IllegalStateException("Impossible d'ouvrir le fichier.");
                output.write(bytes);
                output.flush();
            }
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("filename", filename);
            result.put("location", "Emplacement choisi sur l'appareil");
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Impossible d'enregistrer la pièce jointe : " + error.getMessage(), error);
        }
    }

}
