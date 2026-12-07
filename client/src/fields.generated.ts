// Generated from server/src/actions.ts by scripts/gen-fields.mjs — do not edit by hand.
// Field props mirror the Zod request schemas the server enforces (same
// derivation as @hatch/space-sdk/fields' actionFields macro).
export const FIELDS = {
  "listContacts": {
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "addFriendById": {
    "yueliao_id": {
      "name": "yueliao_id",
      "minLength": 1,
      "required": true,
      "maxLength": 20
    },
    "name": {
      "name": "name",
      "minLength": 1,
      "required": true,
      "maxLength": 40
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "sendFriendRequest": {
    "yueliao_id": {
      "name": "yueliao_id",
      "minLength": 1,
      "required": true,
      "maxLength": 20
    },
    "name": {
      "name": "name",
      "minLength": 1,
      "required": true,
      "maxLength": 40
    },
    "session_token": {
      "name": "session_token"
    }
  },
  "listFriendRequests": {
    "session_token": {
      "name": "session_token"
    }
  },
  "respondFriendRequest": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true
    },
    "decision": {
      "name": "decision"
    },
    "session_token": {
      "name": "session_token"
    }
  },
  "addContact": {
    "name": {
      "name": "name",
      "minLength": 1,
      "required": true,
      "maxLength": 40
    },
    "phone": {
      "name": "phone",
      "maxLength": 30
    },
    "note": {
      "name": "note",
      "maxLength": 80
    }
  },
  "updateContact": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "name": {
      "name": "name",
      "minLength": 1,
      "required": true,
      "maxLength": 40
    },
    "phone": {
      "name": "phone",
      "maxLength": 30
    },
    "note": {
      "name": "note",
      "maxLength": 80
    }
  },
  "deleteContact": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "listConversations": {},
  "getOrCreateConversation": {
    "contact_id": {
      "name": "contact_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "listMessages": {
    "conversation_id": {
      "name": "conversation_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "before_id": {
      "name": "before_id",
      "type": "number",
      "step": 1,
      "min": 1
    },
    "limit": {
      "name": "limit",
      "type": "number",
      "step": 1,
      "min": 1,
      "max": 150
    }
  },
  "markConversationRead": {
    "conversation_id": {
      "name": "conversation_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "through_id": {
      "name": "through_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "sendMessage": {
    "conversation_id": {
      "name": "conversation_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "sender": {
      "name": "sender"
    },
    "text": {
      "name": "text",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "source_lang": {
      "name": "source_lang"
    },
    "client_message_id": {
      "name": "client_message_id",
      "minLength": 1,
      "maxLength": 128
    },
    "translation_override": {
      "name": "translation_override",
      "maxLength": 1000
    }
  },
  "translateMessage": {
    "message_id": {
      "name": "message_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "correctMessage": {
    "message_id": {
      "name": "message_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "translation": {
      "name": "translation",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    }
  },
  "deleteConversation": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "listCalls": {},
  "logCall": {
    "contact_id": {
      "name": "contact_id",
      "type": "number",
      "step": 1,
      "min": 1
    },
    "contact_name": {
      "name": "contact_name",
      "maxLength": 40
    },
    "kind": {
      "name": "kind"
    },
    "direction": {
      "name": "direction"
    },
    "duration_sec": {
      "name": "duration_sec",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 0,
      "max": 86400
    },
    "connected": {
      "name": "connected"
    }
  },
  "deleteCall": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "clearCalls": {},
  "signalCall": {
    "contact_id": {
      "name": "contact_id",
      "type": "number",
      "step": 1,
      "min": 1
    },
    "contact_name": {
      "name": "contact_name",
      "maxLength": 40
    },
    "kind": {
      "name": "kind"
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "pollIncomingCall": {
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "respondCall": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    },
    "response": {
      "name": "response"
    },
    "answer_key": {
      "name": "answer_key"
    }
  },
  "cancelSignal": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "getSignal": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "markCallReady": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "translateText": {
    "text": {
      "name": "text",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "from": {
      "name": "from"
    },
    "to": {
      "name": "to"
    }
  },
  "translateFast": {
    "text": {
      "name": "text",
      "minLength": 1,
      "required": true,
      "maxLength": 300
    },
    "from": {
      "name": "from"
    },
    "to": {
      "name": "to"
    },
    "record": {
      "name": "record"
    }
  },
  "saveTranslation": {
    "source_text": {
      "name": "source_text",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "translated_text": {
      "name": "translated_text",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "from": {
      "name": "from"
    },
    "to": {
      "name": "to"
    }
  },
  "appendCallCaption": {
    "room": {
      "name": "room",
      "minLength": 1,
      "required": true,
      "maxLength": 80
    },
    "uid": {
      "name": "uid",
      "minLength": 1,
      "required": true,
      "maxLength": 80
    },
    "revision": {
      "name": "revision",
      "type": "number",
      "step": 1,
      "min": 1,
      "max": 1000
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    },
    "who": {
      "name": "who"
    },
    "speaker_name": {
      "name": "speaker_name",
      "maxLength": 40
    },
    "original": {
      "name": "original",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "translation": {
      "name": "translation",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "from": {
      "name": "from"
    },
    "at_sec": {
      "name": "at_sec",
      "type": "number",
      "step": 1,
      "min": 0,
      "max": 86400
    }
  },
  "listCallCaptions": {
    "room": {
      "name": "room",
      "minLength": 1,
      "required": true,
      "maxLength": 80
    },
    "after_seq": {
      "name": "after_seq",
      "type": "number",
      "step": 1,
      "min": 0
    },
    "limit": {
      "name": "limit",
      "type": "number",
      "step": 1,
      "min": 1,
      "max": 200
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "askAssistant": {
    "message": {
      "name": "message",
      "minLength": 1,
      "required": true,
      "maxLength": 1000
    },
    "history": {
      "role": {
        "name": "role"
      },
      "content": {
        "name": "content",
        "maxLength": 1000
      }
    }
  },
  "listTranslations": {
    "limit": {
      "name": "limit",
      "type": "number",
      "step": 1,
      "min": 1,
      "max": 100
    }
  },
  "clearTranslations": {},
  "livekitToken": {
    "signal_id": {
      "name": "signal_id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "getSttStatus": {},
  "transcribeSpeech": {
    "audio_base64": {
      "name": "audio_base64",
      "minLength": 1,
      "required": true,
      "maxLength": 12000000
    },
    "content_type": {
      "name": "content_type",
      "minLength": 1,
      "maxLength": 80
    },
    "language": {
      "name": "language"
    },
    "purpose": {
      "name": "purpose"
    },
    "channel": {
      "name": "channel"
    }
  },
  "getTranslationStatus": {},
  "getServiceStatus": {},
  "listGlossary": {},
  "addGlossaryTerm": {
    "zh": {
      "name": "zh",
      "minLength": 1,
      "required": true,
      "maxLength": 60
    },
    "vi": {
      "name": "vi",
      "minLength": 1,
      "required": true,
      "maxLength": 120
    }
  },
  "deleteGlossaryTerm": {
    "id": {
      "name": "id",
      "type": "number",
      "step": 1,
      "required": true,
      "min": 1
    }
  },
  "generateCallNote": {
    "contact_id": {
      "name": "contact_id",
      "type": "number",
      "step": 1,
      "min": 1
    },
    "contact_name": {
      "name": "contact_name",
      "maxLength": 40
    },
    "captions": {
      "who": {
        "name": "who"
      },
      "original": {
        "name": "original",
        "maxLength": 1000
      },
      "translation": {
        "name": "translation",
        "maxLength": 1000
      }
    }
  },
  "askCallAssistant": {
    "question": {
      "name": "question",
      "minLength": 1,
      "required": true,
      "maxLength": 500
    },
    "contact_name": {
      "name": "contact_name",
      "maxLength": 40
    },
    "captions": {
      "who": {
        "name": "who"
      },
      "original": {
        "name": "original",
        "maxLength": 1000
      },
      "translation": {
        "name": "translation",
        "maxLength": 1000
      }
    }
  },
  "livekitDiagInfo": {},
  "getSettings": {
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "updateSettings": {
    "profile_name": {
      "name": "profile_name",
      "minLength": 1,
      "maxLength": 20
    },
    "gender": {
      "name": "gender"
    },
    "region": {
      "name": "region",
      "maxLength": 40
    },
    "email": {
      "name": "email",
      "maxLength": 60
    },
    "signature": {
      "name": "signature",
      "maxLength": 80
    },
    "theme": {
      "name": "theme"
    },
    "subtitle_size": {
      "name": "subtitle_size"
    },
    "auto_translate": {
      "name": "auto_translate"
    },
    "notify_messages": {
      "name": "notify_messages"
    },
    "notify_calls": {
      "name": "notify_calls"
    },
    "show_online": {
      "name": "show_online"
    },
    "read_receipts": {
      "name": "read_receipts"
    },
    "two_factor": {
      "name": "two_factor"
    },
    "ui_language": {
      "name": "ui_language"
    },
    "default_from": {
      "name": "default_from"
    },
    "default_to": {
      "name": "default_to"
    },
    "no_translate_lang": {
      "name": "no_translate_lang"
    },
    "logged_out": {
      "name": "logged_out"
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    },
    "livekit_ws_url": {
      "name": "livekit_ws_url",
      "maxLength": 300
    },
    "livekit_api_key": {
      "name": "livekit_api_key",
      "maxLength": 120
    },
    "livekit_api_secret": {
      "name": "livekit_api_secret",
      "maxLength": 300
    },
    "deepgram_api_key": {
      "name": "deepgram_api_key",
      "maxLength": 300
    },
    "groq_api_key": {
      "name": "groq_api_key",
      "maxLength": 300
    }
  },
  "clearAllData": {},
  "submitFeedback": {
    "content": {
      "name": "content",
      "minLength": 1,
      "required": true,
      "maxLength": 500
    },
    "contact": {
      "name": "contact",
      "maxLength": 60
    }
  },
  "listFeedback": {},
  "getMailStatus": {},
  "sendEmailCode": {
    "email": {
      "name": "email",
      "minLength": 3,
      "required": true,
      "maxLength": 60
    },
    "purpose": {
      "name": "purpose"
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "registerAccount": {
    "email": {
      "name": "email",
      "minLength": 3,
      "required": true,
      "maxLength": 60
    },
    "code": {
      "name": "code"
    },
    "password": {
      "name": "password",
      "minLength": 6,
      "required": true,
      "maxLength": 64
    }
  },
  "loginWithPassword": {
    "email": {
      "name": "email",
      "minLength": 3,
      "required": true,
      "maxLength": 60
    },
    "password": {
      "name": "password",
      "minLength": 1,
      "required": true,
      "maxLength": 64
    }
  },
  "loginWithCode": {
    "email": {
      "name": "email",
      "minLength": 3,
      "required": true,
      "maxLength": 60
    },
    "code": {
      "name": "code"
    }
  },
  "changeAccountEmail": {
    "new_email": {
      "name": "new_email",
      "minLength": 3,
      "required": true,
      "maxLength": 60
    },
    "code": {
      "name": "code"
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "changePassword": {
    "current_password": {
      "name": "current_password",
      "minLength": 1,
      "required": true,
      "maxLength": 64
    },
    "new_password": {
      "name": "new_password",
      "minLength": 6,
      "required": true,
      "maxLength": 64
    },
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  },
  "getTelegramAuthConfig": {},
  "checkTelegramLoginReady": {
    "redirect_uri": {
      "name": "redirect_uri",
      "minLength": 1,
      "required": true,
      "maxLength": 500
    }
  },
  "loginWithTelegram": {
    "code": {
      "name": "code",
      "minLength": 1,
      "required": true,
      "maxLength": 2048
    },
    "code_verifier": {
      "name": "code_verifier",
      "minLength": 43,
      "required": true,
      "maxLength": 128
    },
    "redirect_uri": {
      "name": "redirect_uri",
      "minLength": 1,
      "required": true,
      "maxLength": 500
    },
    "nonce": {
      "name": "nonce",
      "minLength": 8,
      "required": true,
      "maxLength": 128
    }
  },
  "loginWithTelegramMiniApp": {
    "init_data": {
      "name": "init_data",
      "minLength": 1,
      "required": true,
      "maxLength": 8192
    }
  },
  "deleteAccount": {
    "session_token": {
      "name": "session_token",
      "maxLength": 128
    }
  }
} as const;

export type FieldProps = {
  name?: string;
  type?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number | "any";
};

export function actionFields<T>(_phantom?: T): typeof FIELDS {
  return FIELDS;
}
