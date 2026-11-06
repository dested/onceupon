Hello App Review team, thank you for the message.

Here are the answers for Squiggletale 1.0.0. They are also in the App Review Notes.

1. Third-party analytics: No. The app has no third-party analytics SDK and sends nothing to an analytics service.

2. Third-party advertising: No. The app shows no ads, has no ad network SDK, and does not use the advertising identifier or App Tracking Transparency. Apple's AdServices framework is linked in the binary, but the app never requests or sends an attribution token.

3. Data shared with third parties: Yes, one kind of data, for one purpose.
- What: the words of the story, as text.
- Who and why: Anthropic, whose AI chooses what the crayon draws. The words go through our server.
- When: only after a grown-up answers the grown-up question and taps "I agree" on the "Before the first story" card. "Drawing with AI" in Grown-ups turns it off, and drawing then stops.
- Not sent: audio, name, account, device identifier or location.
- Where it is stored: on Anthropic's systems in the United States, though its AI may process the words in other regions. Anthropic does not train on the words and deletes them within 30 days, unless the law or its abuse checks require keeping them longer.
Service providers: Amazon Web Services hosts our server, database and backups in the United States. Apple handles in-app purchases and on-device speech recognition. The voice recording is not sent to Apple, Anthropic or us unless a grown-up shares a story with voice.

4. Other data the app collects, kept on our own server at Amazon Web Services in the United States. None of it is used for advertising or tracking, and none of it goes to a third party for analytics.
- Device record: a random device id the app creates, minutes balance and history, app version, App Store storefront and consent choices. Used to run the minutes. Deleted after 18 months without use if the balance is empty.
- Story session and drawing-request records: time, length and cost, without the words. Used to meter minutes and for our own usage reports. Kept 180 days.
- Words the crayon refused to draw, masked. Used to improve the safety filter. Kept 30 days.
- Purchase records from Apple. Kept for accounting.
- Shared stories, only when a grown-up makes a link: the drawing, the words with rude words masked, and the voice recording only if the grown-up chooses. Kept 90 days, or until a grown-up takes the link down.
- Backups of the above. Kept 30 days.
IP addresses are used in memory for rate limits and are not saved by the app's server code.

A parent can ask us to show or delete this data at https://squiggletale.com/delete-my-data, or through "Delete my data" in Grown-ups. The privacy policy is at https://squiggletale.com/privacy.

We have resubmitted the app. If anything else is needed, please list every remaining issue in your reply so we can resolve them together.
