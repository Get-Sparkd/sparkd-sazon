import React from 'react';

export function PrivacyPolicy() {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--sazon-cream)', padding: '0 0 80px', fontFamily: 'system-ui, -apple-system, sans-serif' }}>

      {/* Header */}
      <div style={{ background: 'var(--sazon-burgundy)', padding: '32px 24px 28px' }}>
        <div style={{ maxWidth: 760, margin: '0 auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
              <path d="M22 4L10 16h6l-4 12 12-16h-6L22 4z" fill="#96682F" />
            </svg>
            <span style={{ color: '#fff', fontWeight: 700, fontSize: 18, letterSpacing: 0.5 }}>SPARK'D SAZON</span>
          </div>
          <h1 style={{ color: '#fff', fontSize: 30, fontWeight: 800, margin: '0 0 6px' }}>Privacy Policy</h1>
          <p style={{ color: 'rgba(255,255,255,0.7)', fontSize: 13, margin: 0 }}>
            Effective date: March 26, 2026 &nbsp;·&nbsp; Last updated: May 23, 2026
          </p>
        </div>
      </div>

      {/* Important notice banner */}
      <div style={{ background: '#fef3c7', borderBottom: '1px solid #f59e0b', padding: '14px 24px' }}>
        <div style={{ maxWidth: 760, margin: '0 auto', fontSize: 13, color: '#92400e', lineHeight: 1.6 }}>
          <strong>⚠️ Not Legal or Medical Advice.</strong> The information and features provided by Spark'd Sazon are for
          general informational and wellness-tracking purposes only. Nothing in this app or on this website constitutes
          medical, nutritional, dietary, or health advice. Always consult a qualified healthcare professional before
          making changes to your diet, exercise, or health regimen.
        </div>
      </div>

      <div style={{ maxWidth: 760, margin: '0 auto', padding: '36px 24px' }}>

        {/* TOC */}
        <div style={{ background: '#fff', border: '1px solid var(--sazon-border)', borderRadius: 12, padding: '20px 24px', marginBottom: 36 }}>
          <p style={{ fontWeight: 700, color: 'var(--sazon-burgundy)', margin: '0 0 10px', fontSize: 15 }}>Contents</p>
          <ol style={{ margin: 0, paddingLeft: 20, color: 'var(--sazon-cocoa)', lineHeight: 2, fontSize: 14 }}>
            {[
              'Overview & Acceptance', 'Information We Collect', 'How We Use Your Information',
              'Legal Bases for Processing (GDPR)', 'Data Sharing & Disclosure', 'Data Retention',
              'Security', 'Your Privacy Rights', 'California Privacy Rights (CCPA/CPRA)',
              "Children's Privacy (COPPA)", 'Health Information & Medical Disclaimer',
              'Nutritional Data Accuracy Disclaimer', 'No Guarantee of Results',
              'Camera & Device Permissions', 'Third-Party Services & Links',
              'International Data Transfers', 'Limitation of Liability',
              'Disclaimer of Warranties', 'Indemnification', 'Dispute Resolution & Arbitration',
              'Governing Law', 'Changes to This Policy', 'Contact Us',
            ].map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ol>
        </div>

        {/* ── 1 ── */}
        <Section title="1. Overview & Acceptance">
          <P>
            Spark'd Sazon ("Company," "we," "our," or "us") operates the Spark'd Sazon mobile application and
            website (collectively, the <strong>"Service"</strong>). This Privacy Policy describes how we collect,
            use, store, disclose, and protect information about you when you use the Service.
          </P>
          <P>
            <strong>By creating an account, downloading the app, or otherwise accessing or using the Service,
            you acknowledge that you have read, understood, and agree to be bound by this Privacy Policy in
            full.</strong> If you do not agree with any part of this policy, you must immediately discontinue
            use of the Service.
          </P>
          <P>
            This policy applies to all users worldwide. Additional rights may apply depending on your
            jurisdiction — see Sections 8, 9, and 10 for details.
          </P>
        </Section>

        {/* ── 2 ── */}
        <Section title="2. Information We Collect">
          <SubHeading>2.1 Information You Provide Directly</SubHeading>
          <ul style={listStyle}>
            <li><strong>Account data:</strong> name, email address, phone number, and hashed password when you register. A phone number is required so Diana can reach you; you can update it in Settings.</li>
            <li><strong>Optional contact details:</strong> an Instagram handle (and any other social handles you add in Settings), if you choose to provide them. You can edit or clear them at any time in Settings.</li>
            <li><strong>Referral attribution:</strong> your own referral code, and the referral code you entered when you registered, if any, so we know who referred you.</li>
            <li><strong>Targets & setup:</strong> the daily macro targets and meals per day you enter, and whether those targets were assigned by your coach or calculated in the app. If you use the optional macro calculator and save its result, the height, weight, age, gender, activity level and goal you entered for it are stored on your profile (the same optional body stats you can edit or clear in Settings). A calculator preview you don't save stores nothing.</li>
            <li><strong>Food & nutrition logs:</strong> meals, food items, portion sizes, and nutritional information you log manually, via barcode scan, or through food search.</li>
            <li><strong>User-generated content:</strong> notes, custom recipes, and feedback you submit.</li>
            <li><strong>Payment information:</strong> if you purchase a subscription, payment is processed by Stripe through hosted Checkout. We never receive your card number. We store your subscription and trial status, plan and period dates, and any in-app coupon codes you redeem with the free time granted — never card details.</li>
            <li><strong>Communications:</strong> messages you send to our support team.</li>
          </ul>

          <SubHeading>2.2 Information Collected Automatically</SubHeading>
          <ul style={listStyle}>
            <li><strong>Device information:</strong> device type, model, operating system, app version, and unique device identifiers.</li>
            <li><strong>Usage data:</strong> screens visited, features used, session duration, and interaction events (collected in anonymised or pseudonymised form).</li>
            <li><strong>Log data:</strong> IP address, timestamps, error reports, and crash diagnostics.</li>
            <li><strong>Cookies & local storage:</strong> we use cookies and local storage to maintain your session and remember preferences. You may disable cookies in your browser settings, though some features may not function correctly.</li>
          </ul>

          <SubHeading>2.3 Camera & Barcode Data</SubHeading>
          <P>
            We request camera access solely for the barcode scanning feature. Camera frames are processed
            entirely on-device in real time — no images or video are captured, stored, transmitted, or
            shared with us or any third party.
          </P>

          <SubHeading>2.4 What Your Coach Can See</SubHeading>
          <P>
            Spark'd Sazon is Diana's coaching app. Diana (your coach) has read-only access to your
            app activity: your targets and meal setup, recipes you choose, food you log,
            daily totals, adherence and planner use, along with the phone number,
            Instagram handle and referral attribution described above, so she can reach you.
            Those contact details are visible only to you and Diana — never to other clients
            and never public. She uses this only to coach you and
            improve her menu. Other clients cannot see your data. This product collects no
            health-app, workout or activity-tracking data — only the optional body stats
            described above, if you enter them — and your data is never used for advertising
            and never sold.
          </P>

          <SubHeading>2.5 Information We Do Not Collect</SubHeading>
          <P>
            We do not collect precise GPS location, contacts, biometric identifiers
            or information from third-party social networks unless you
            explicitly grant such access. If you tap the microphone, your short
            voice clip is sent to our server and ElevenLabs only to turn it
            into text for your food log; we do not store the audio.
          </P>
        </Section>

        {/* ── 3 ── */}
        <Section title="3. How We Use Your Information">
          <P>We use the information we collect for the following purposes:</P>
          <ul style={listStyle}>
            <li>To create and manage your account and authenticate your identity.</li>
            <li>To portion coach recipes to the daily targets you enter and rebalance your day.</li>
            <li>To estimate foods you describe or photograph for your log.</li>
            <li>To display your logged food and plans back to you.</li>
            <li>To process payments and manage subscriptions.</li>
            <li>To send transactional communications (account verification, password reset, billing receipts).</li>
            <li><strong>To contact you:</strong> Spark'd Sazon and Diana (your coach) may use your email address, phone number, and Instagram handle (if you provide it) to contact you about your account, subscription and billing, coaching and check-ins, support, and app and menu updates. Your contact details are visible to Diana, are never shown to other clients, and are never sold.</li>
            <li><strong>Marketing, only if you opt in:</strong> see Section 3.1.</li>
            <li>To diagnose technical issues and improve the performance and features of the Service.</li>
            <li>To detect and prevent fraud, abuse, and security incidents.</li>
            <li>To comply with applicable legal obligations.</li>
          </ul>
          <P>
            <strong>We do not sell, rent, or trade your personal data to third parties for their marketing
            purposes.</strong> We do not use your health or nutrition data for advertising or profiling unrelated
            to the Service.
          </P>

          <SubHeading>3.1 Marketing Texts, Email &amp; Instagram</SubHeading>
          <P>
            <strong>Marketing texts are opt-in only:</strong> registration has one optional,
            unchecked checkbox for them, and consent is <strong>not a condition of registration
            or purchase</strong>. Marketing email and Instagram are covered below.
          </P>
          <P>
            <strong>Texts:</strong> if you check the text box, Spark'd Sazon / Diana may text offers
            and updates to the number you consented for, including by automated text. Message
            frequency varies. Message and data rates may apply. Reply <strong>STOP</strong> to opt
            out at any time, <strong>HELP</strong> for help, or turn marketing texts off in Settings.
            If you change your phone number, text consent does not carry to the new number — you
            would need to opt in again. We keep a consent record (the number, the exact wording
            and version you agreed to, timestamp, and source).
          </P>
          <P>
            <strong>No mobile information will be shared with third parties or affiliates for
            marketing or promotional purposes. Text messaging originator opt-in data and consent
            will not be shared with any third parties.</strong>
          </P>
          <P>
            <strong>Email &amp; Instagram:</strong> we may send offers, new menus, and coaching
            promos by email, and Diana may message you on Instagram about coaching and offers if
            you provided your handle (clearing your handle in Settings removes that route).
            Marketing emails will include an unsubscribe link, and you can opt out of marketing
            email in Settings at any time. Transactional and coaching contact about your own
            account is separate from marketing. We do not sell your contact details or share them
            for third-party marketing.
          </P>
        </Section>

        {/* ── 4 ── */}
        <Section title="4. Legal Bases for Processing (GDPR)">
          <P>
            If you are located in the European Economic Area (EEA), United Kingdom, or Switzerland, we
            process your personal data under the following legal bases under the General Data Protection
            Regulation (GDPR) and UK GDPR:
          </P>
          <ul style={listStyle}>
            <li><strong>Contract performance (Art. 6(1)(b)):</strong> processing necessary to provide the Service you requested.</li>
            <li><strong>Legitimate interests (Art. 6(1)(f)):</strong> analytics, fraud prevention, and service improvement, where these interests are not overridden by your rights.</li>
            <li><strong>Legal obligation (Art. 6(1)(c)):</strong> compliance with applicable law.</li>
            <li><strong>Consent (Art. 6(1)(a)):</strong> for optional communications or processing activities where we request your consent. You may withdraw consent at any time without affecting prior processing.</li>
            <li><strong>Special category data (Art. 9(2)(a)):</strong> health-related data (body metrics, nutrition logs) is processed only with your explicit consent, which you provide when you voluntarily enter this information.</li>
          </ul>
        </Section>

        {/* ── 5 ── */}
        <Section title="5. Data Sharing & Disclosure">
          <P>We share your information only in the following circumstances:</P>

          <SubHeading>5.1 Service Providers</SubHeading>
          <P>
            We engage trusted third-party vendors to help operate the Service (e.g. cloud hosting,
            database services, email delivery, payment processing, analytics). These providers access
            data only as necessary to perform their services and are contractually bound to protect it.
          </P>

          <SubHeading>5.2 Legal Requirements</SubHeading>
          <P>
            We may disclose your information if required by law, subpoena, court order, or government
            request, or if we believe in good faith that disclosure is necessary to protect our rights,
            your safety, or the safety of others.
          </P>

          <SubHeading>5.3 Business Transfers</SubHeading>
          <P>
            In the event of a merger, acquisition, financing, or sale of all or a portion of our
            business, your data may be transferred to the acquiring entity. We will notify you via
            email or prominent notice in the app before your data is transferred and becomes subject
            to a different privacy policy.
          </P>

          <SubHeading>5.4 Aggregated / Anonymised Data</SubHeading>
          <P>
            We may share aggregated, anonymised, or de-identified data that cannot reasonably be used
            to identify you with partners, researchers, or the public.
          </P>

          <SubHeading>5.5 With Your Consent</SubHeading>
          <P>We may share your data with third parties when you have given us explicit consent to do so.</P>
        </Section>

        {/* ── 6 ── */}
        <Section title="6. Data Retention">
          <P>
            We retain your personal data for as long as your account is active or as needed to provide
            the Service. You may request deletion of your account at any time via{' '}
            <strong>Settings → Delete Account</strong>. Upon deletion:
          </P>
          <ul style={listStyle}>
            <li>Your account and personally identifiable information will be permanently deleted within <strong>30 days</strong>.</li>
            <li>Anonymised, aggregated data derived from your usage may be retained indefinitely.</li>
            <li>We may retain certain information as required by law (e.g. financial records for tax purposes) for up to <strong>7 years</strong>.</li>
            <li>Backup copies may persist for up to <strong>90 days</strong> before being purged from all systems.</li>
          </ul>
        </Section>

        {/* ── 7 ── */}
        <Section title="7. Security">
          <P>
            We implement commercially reasonable technical and organisational security measures,
            including encryption in transit (TLS 1.2+), encryption at rest, hashed and salted
            passwords, role-based access controls, and regular security reviews.
          </P>
          <Callout>
            <strong>Important:</strong> No method of electronic storage or transmission over the internet
            is 100% secure. While we strive to use commercially acceptable means to protect your data,
            <strong> we cannot guarantee absolute security</strong>, and we disclaim liability for any
            unauthorised access, disclosure, or loss of data that occurs despite our reasonable safeguards.
            You use the Service at your own risk.
          </Callout>
        </Section>

        {/* ── 8 ── */}
        <Section title="8. Your Privacy Rights">
          <P>
            Depending on your jurisdiction, you may have the following rights regarding your personal data.
            To exercise any right, contact us at{' '}
            <a href="mailto:privacy@example.com" style={linkStyle}>privacy@example.com</a>.
            We will respond within 30 days (or as required by applicable law).
          </P>
          <ul style={listStyle}>
            <li><strong>Access:</strong> request a copy of the personal data we hold about you.</li>
            <li><strong>Rectification:</strong> request correction of inaccurate or incomplete data.</li>
            <li><strong>Erasure ("right to be forgotten"):</strong> request deletion of your personal data, subject to legal retention requirements.</li>
            <li><strong>Restriction:</strong> request that we limit how we process your data in certain circumstances.</li>
            <li><strong>Data portability:</strong> receive your data in a structured, machine-readable format.</li>
            <li><strong>Objection:</strong> object to processing based on legitimate interests or for direct marketing.</li>
            <li><strong>Withdraw consent:</strong> withdraw consent at any time where processing is based on consent, without affecting prior lawful processing.</li>
            <li><strong>Lodge a complaint:</strong> EU/UK residents may lodge a complaint with their local supervisory authority (e.g. the ICO in the UK).</li>
          </ul>
          <P>
            We will not discriminate against you for exercising any of your privacy rights.
          </P>
        </Section>

        {/* ── 9 ── */}
        <Section title="9. California Privacy Rights (CCPA / CPRA)">
          <P>
            If you are a California resident, the California Consumer Privacy Act (CCPA) as amended by
            the California Privacy Rights Act (CPRA) grants you the following additional rights:
          </P>
          <ul style={listStyle}>
            <li><strong>Right to Know:</strong> the categories and specific pieces of personal information we collect, the purposes for which it is used, and the categories of third parties with whom it is shared.</li>
            <li><strong>Right to Delete:</strong> request deletion of personal information we have collected, subject to certain exceptions.</li>
            <li><strong>Right to Correct:</strong> request correction of inaccurate personal information.</li>
            <li><strong>Right to Opt-Out of Sale or Sharing:</strong> we do not sell or share personal information for cross-context behavioural advertising. No opt-out is required, but you may contact us to confirm.</li>
            <li><strong>Right to Limit Use of Sensitive Personal Information:</strong> we use sensitive data (health metrics) only to provide the Service, not for secondary purposes.</li>
            <li><strong>Right to Non-Discrimination:</strong> we will not deny services, charge different prices, or provide a different level of quality for exercising your rights.</li>
          </ul>
          <P>
            To exercise your California rights, email{' '}
            <a href="mailto:privacy@example.com" style={linkStyle}>privacy@example.com</a>{' '}
            with "California Privacy Request" in the subject line. We may need to verify your identity
            before processing your request.
          </P>
        </Section>

        {/* ── 10 ── */}
        <Section title="10. Children's Privacy (COPPA)">
          <P>
            The Service is intended for users aged <strong>13 and older</strong> (or 16 and older where
            required by applicable law, such as in certain EU member states). We do not knowingly collect,
            solicit, or maintain personal information from children under 13 (or the applicable minimum age
            in your jurisdiction).
          </P>
          <P>
            If we learn that we have inadvertently collected personal information from a child below the
            applicable age without verified parental consent, we will delete that information promptly.
            If you believe a child has provided us with personal data, please contact us immediately at{' '}
            <a href="mailto:privacy@example.com" style={linkStyle}>privacy@example.com</a>.
          </P>
        </Section>

        {/* ── 11 ── */}
        <Section title="11. Health Information & Medical Disclaimer">
          <Callout color="red">
            <strong>IMPORTANT — PLEASE READ CAREFULLY.</strong>
            <br /><br />
            Spark'd Sazon is a <strong>general wellness and nutrition-tracking tool</strong>. It is{' '}
            <strong>NOT</strong> a medical device, a clinical nutrition service, or a substitute for
            professional medical, dietary, or healthcare advice, diagnosis, or treatment.
            <br /><br />
            The nutritional targets, macro calculations, meal recommendations, AI coaching responses,
            and any other content provided by the Service are generated algorithmically based on
            information you enter and are intended for general informational purposes only. They are{' '}
            <strong>not tailored medical advice</strong>.
            <br /><br />
            <strong>Always seek the advice of a qualified physician, registered dietitian, or other
            licensed healthcare professional</strong> before beginning any diet, nutrition plan, or
            exercise programme, or if you have any questions regarding a medical condition. Never
            disregard professional medical advice or delay seeking it because of something you have
            read or seen in Spark'd Sazon.
            <br /><br />
            Spark'd Sazon expressly disclaims all liability for any health-related decisions you make
            based on information provided by the Service. Use of the Service in connection with any
            medical condition is entirely at your own risk.
          </Callout>
          <P>
            Spark'd Sazon is <strong>not a HIPAA-covered entity</strong>. Health-related information you
            voluntarily enter into the app (e.g. weight, dietary goals) is not protected health
            information (PHI) as defined under HIPAA. We nonetheless treat this data with a high level
            of care and protect it as described in this policy.
          </P>
        </Section>

        {/* ── 12 ── */}
        <Section title="12. Nutritional Data Accuracy Disclaimer">
          <P>
            Nutritional information displayed in the Service is sourced from third-party databases
            including Open Food Facts and the USDA FoodData Central API. <strong>We make no
            representations or warranties regarding the accuracy, completeness, reliability, or
            suitability of any nutritional data.</strong> Food manufacturers may change ingredients
            and nutritional content without notice, and database entries may contain errors.
          </P>
          <P>
            You acknowledge that nutritional data is provided <strong>"as is"</strong> and that you
            use it entirely at your own risk. Spark'd Sazon shall not be liable for any harm, injury,
            illness, or adverse outcome resulting from reliance on nutritional information displayed
            in the Service.
          </P>
        </Section>

        {/* ── 13 ── */}
        <Section title="13. No Guarantee of Results">
          <P>
            Spark'd Sazon makes <strong>no guarantees, representations, or warranties</strong> that use
            of the Service will result in weight loss, improved fitness, better health outcomes, or
            any other specific result. Individual results vary significantly based on factors entirely
            outside our control, including but not limited to genetics, medical conditions, adherence,
            and lifestyle factors.
          </P>
        </Section>

        {/* ── 14 ── */}
        <Section title="14. Billing, Subscriptions & Refund Policy">
          <Callout color="red">
            <strong>ALL PURCHASES ARE FINAL. WE DO NOT OFFER REFUNDS UNDER ANY CIRCUMSTANCES.</strong>
          </Callout>

          <SubHeading>14.1 No Refunds</SubHeading>
          <P>
            To the maximum extent permitted by applicable law, <strong>all subscription fees and
            in-app purchases are non-refundable</strong>. This applies without exception to:
          </P>
          <ul style={listStyle}>
            <li>Unused portions of a subscription period.</li>
            <li>Subscriptions you forget to cancel before a renewal date.</li>
            <li>Subscriptions purchased by mistake or on behalf of another person.</li>
            <li>Situations where you are dissatisfied with the Service for any reason.</li>
            <li>Accounts suspended or terminated due to violation of our Terms of Service.</li>
            <li>Periods during which the Service was unavailable due to maintenance or outages.</li>
          </ul>
          <P>
            By completing a purchase you acknowledge and agree that you are not entitled to any refund,
            credit, or compensation of any kind.
          </P>

          <SubHeading>14.2 Subscription Cancellation</SubHeading>
          <P>
            You may cancel your subscription at any time. Cancellation is effective at the{' '}
            <strong>end of your current billing period</strong> — you will continue to have access
            to paid features until that date. <strong>Cancellation does not entitle you to a
            pro-rated refund or credit for any unused time.</strong>
          </P>
          <P>To cancel your subscription:</P>
          <ul style={listStyle}>
            <li>Settings → Manage Subscription opens the Stripe Billing Portal, where you can cancel.</li>
          </ul>

          <SubHeading>14.3 Deleting Your Account</SubHeading>
          <Callout color="yellow">
            <strong>Important:</strong> Cancel your Stripe subscription in the Billing Portal before deleting your account.
          </Callout>

          <SubHeading>14.4 Price Changes</SubHeading>
          <P>
            We reserve the right to change subscription prices at any time. If we change the price
            of your subscription, we will provide reasonable advance notice. Your continued use of
            the Service after a price change takes effect constitutes your acceptance of the new price.
            If you do not agree to the new price, you must cancel your subscription before the change
            takes effect.
          </P>

        </Section>

        {/* ── 14 ── */}
        <Section title="14. Camera & Device Permissions">
          <P>The Service may request the following device permissions:</P>
          <ul style={listStyle}>
            <li>
              <strong>Camera:</strong> used exclusively for barcode scanning to identify food items.
              No images or video are stored or transmitted. You may deny this permission; barcode
              scanning will be unavailable but all other features will function normally.
            </li>
            <li>
              <strong>Notifications (optional):</strong> used to send meal reminders and coaching
              nudges if you opt in. You may revoke this permission in your device settings at any time.
            </li>
          </ul>
        </Section>

        {/* ── 15 ── */}
        <Section title="15. Third-Party Services & Links">
          <P>
            The Service integrates with or links to third-party services. We are not responsible for
            the privacy practices or content of any third-party service. We encourage you to review
            their privacy policies:
          </P>
          <ul style={listStyle}>
            <li><strong>Stripe</strong> — subscription checkout and billing</li>
            <li><strong>Open Food Facts</strong> — open food product database (<a href="https://world.openfoodfacts.org/privacy" style={linkStyle} target="_blank" rel="noreferrer">privacy policy</a>)</li>
            <li><strong>USDA FoodData Central</strong> — US government nutritional data (public API, no personal data transmitted)</li>
          </ul>
          <P>
            Spark'd Sazon has no control over, and assumes no responsibility for, the content, privacy
            policies, or practices of any third-party websites or services. Your interactions with
            those services are governed solely by their own terms and policies.
          </P>
        </Section>

        {/* ── 15b ── */}
        <Section title="16. Geographic Restrictions — United States Only">
          <Callout color="yellow">
            <strong>The Service is currently available to residents of the United States only.</strong>{' '}
            By registering for an account you represent and warrant that you are physically located
            in, and a resident of, the United States. Access to the Service from outside the United
            States is strictly prohibited.
          </Callout>
          <P>
            We reserve the right to restrict, suspend, or terminate access to the Service for any
            user we reasonably believe is accessing it from outside the United States, without notice
            and without liability of any kind. Use of a VPN, proxy, or other means to circumvent
            geographic restrictions is a violation of our Terms of Service and may result in
            immediate account termination without refund.
          </P>
          <P>
            Spark'd Sazon makes no representation that the Service is appropriate or available for use
            outside the United States. Those who access the Service from other locations do so at
            their own initiative and are solely responsible for compliance with local laws.
          </P>
        </Section>

        {/* ── 16 ── */}
        <Section title="17. International Data Transfers">
          <P>
            Spark'd Sazon is operated from the United States. If you access the Service from outside
            the United States, your information may be transferred to, stored, and processed in the
            United States or other countries where our service providers operate. These countries
            may have data protection laws that differ from those in your jurisdiction.
          </P>
          <P>
            For transfers from the EEA or UK, we rely on appropriate safeguards such as Standard
            Contractual Clauses (SCCs) approved by the European Commission or the UK Information
            Commissioner's Office, as applicable.
          </P>
          <P>
            By using the Service, you consent to the transfer of your information to the United
            States and other countries as described herein.
          </P>
        </Section>

        {/* ── 17 ── */}
        <Section title="17. Limitation of Liability">
          <Callout color="red">
            <strong>TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, SPARK'D SAZON, ITS OFFICERS,
            DIRECTORS, EMPLOYEES, SHAREHOLDERS, CONTRACTORS, AGENTS, LICENSORS, SUCCESSORS, AND
            SERVICE PROVIDERS SHALL HAVE ABSOLUTELY NO LIABILITY WHATSOEVER TO YOU OR ANY THIRD
            PARTY FOR ANY CLAIM, LOSS, OR DAMAGE OF ANY KIND.</strong>
            <br /><br />
            WITHOUT LIMITING THE FOREGOING, IN NO EVENT SHALL ANY SPARK'D SAZON PARTY BE LIABLE FOR:
            <br /><br />
            (a) ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES;<br />
            (b) LOSS OF PROFITS, REVENUE, DATA, GOODWILL, OR BUSINESS OPPORTUNITIES;<br />
            (c) PERSONAL INJURY, ILLNESS, DEATH, OR ADVERSE HEALTH OUTCOMES OF ANY KIND;<br />
            (d) RELIANCE ON ANY NUTRITIONAL, DIETARY, CALORIC, OR HEALTH INFORMATION IN THE SERVICE;<br />
            (e) ERRORS, INACCURACIES, OR OMISSIONS IN FOOD OR NUTRITIONAL DATA;<br />
            (f) UNAUTHORISED ACCESS TO, LOSS, OR ALTERATION OF YOUR DATA OR TRANSMISSIONS;<br />
            (g) CONDUCT OR CONTENT OF ANY THIRD PARTY ON OR VIA THE SERVICE;<br />
            (h) ANY INTERRUPTION, SUSPENSION, OR TERMINATION OF THE SERVICE;<br />
            (i) BUGS, VIRUSES, TROJAN HORSES, OR SIMILAR HARMFUL CODE;<br />
            (j) ANY OTHER MATTER ARISING OUT OF OR IN CONNECTION WITH THE SERVICE —
            <br /><br />
            REGARDLESS OF WHETHER SUCH DAMAGES ARE BASED ON WARRANTY, CONTRACT, TORT (INCLUDING
            NEGLIGENCE), STRICT LIABILITY, STATUTE, OR ANY OTHER LEGAL THEORY, AND EVEN IF GET
            SPARKD HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.
            <br /><br />
            <strong>TO THE MAXIMUM EXTENT PERMITTED BY LAW, SPARK'D SAZON'S TOTAL CUMULATIVE
            LIABILITY TO YOU FOR ALL CLAIMS ARISING OUT OF OR RELATED TO THE SERVICE IS ZERO (£0 / $0 / €0).</strong>
            <br /><br />
            CERTAIN JURISDICTIONS DO NOT ALLOW THE EXCLUSION OR LIMITATION OF LIABILITY FOR
            CERTAIN TYPES OF DAMAGES (E.G. DEATH OR PERSONAL INJURY CAUSED BY GROSS NEGLIGENCE
            OR FRAUD). IN SUCH JURISDICTIONS, OUR LIABILITY IS LIMITED TO THE MINIMUM EXTENT
            REQUIRED BY APPLICABLE LAW AND NOTHING IN THIS POLICY SHALL EXCLUDE LIABILITY THAT
            CANNOT LAWFULLY BE EXCLUDED.
          </Callout>
        </Section>

        {/* ── 18 ── */}
        <Section title="18. Disclaimer of Warranties">
          <Callout color="red">
            THE SERVICE IS PROVIDED ON AN <strong>"AS IS"</strong> AND <strong>"AS AVAILABLE"</strong>{' '}
            BASIS WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
            TO IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE,
            NON-INFRINGEMENT, ACCURACY OF NUTRITIONAL DATA, OR UNINTERRUPTED OR ERROR-FREE OPERATION.
            <br /><br />
            WE DO NOT WARRANT THAT THE SERVICE WILL MEET YOUR REQUIREMENTS, THAT RESULTS OBTAINED
            THROUGH THE SERVICE WILL BE ACCURATE OR RELIABLE, OR THAT ANY ERRORS WILL BE CORRECTED.
            <br /><br />
            YOUR USE OF THE SERVICE IS ENTIRELY AT YOUR OWN RISK.
          </Callout>
        </Section>

        {/* ── 19 ── */}
        <Section title="19. Indemnification">
          <P>
            You agree to defend, indemnify, and hold harmless Spark'd Sazon and its officers, directors,
            employees, contractors, agents, licensors, and service providers from and against any and
            all claims, damages, obligations, losses, liabilities, costs, and expenses (including
            reasonable attorneys' fees) arising from:
          </P>
          <ul style={listStyle}>
            <li>your use of or inability to use the Service;</li>
            <li>your violation of this Privacy Policy or our Terms of Service;</li>
            <li>your violation of any third-party rights, including intellectual property or privacy rights;</li>
            <li>any claim that your use of the Service caused harm to a third party;</li>
            <li>any health-related decision you make based on information from the Service.</li>
          </ul>
        </Section>

        {/* ── 20 ── */}
        <Section title="20. Dispute Resolution & Arbitration">
          <P>
            <strong>Please read this section carefully — it affects your legal rights.</strong>
          </P>
          <P>
            Except for disputes that qualify for small claims court, any dispute, controversy, or
            claim arising out of or relating to this Privacy Policy, the Service, or your use thereof
            shall be resolved by <strong>binding individual arbitration</strong> administered by the
            American Arbitration Association (AAA) under its Consumer Arbitration Rules. Arbitration
            will take place in English and, unless otherwise required by the AAA rules, on a
            documents-only basis.
          </P>
          <P>
            <strong>Class Action Waiver:</strong> You and Spark'd Sazon agree that each may bring claims
            against the other only in your or its individual capacity and not as a plaintiff or class
            member in any purported class, representative, or collective action or proceeding. No
            arbitrator shall have authority to consolidate more than one person's claims.
          </P>
          <P>
            Notwithstanding the foregoing, either party may seek injunctive or other equitable relief
            in a court of competent jurisdiction to prevent irreparable harm pending arbitration.
          </P>
          <P>
            <strong>EU/UK users:</strong> Nothing in this section limits your rights to bring a complaint
            before your local data protection supervisory authority or applicable consumer protection body.
          </P>
        </Section>

        {/* ── 21 ── */}
        <Section title="21. Governing Law">
          <P>
            This Privacy Policy and any disputes arising hereunder shall be governed by and construed
            in accordance with the laws of the <strong>State of Delaware, United States</strong>,
            without regard to its conflict-of-law provisions. To the extent court proceedings are
            permitted under Section 20, you consent to the exclusive jurisdiction of the state and
            federal courts located in Delaware.
          </P>
          <P>
            If you are an EU or UK resident, mandatory consumer protection laws of your country of
            residence may apply in addition to the above.
          </P>
        </Section>

        {/* ── 22 ── */}
        <Section title="22. Changes to This Policy">
          <P>
            We reserve the right to update this Privacy Policy at any time. When we make material
            changes, we will update the effective date at the top of this page and provide notice
            via in-app notification or email at least <strong>14 days</strong> before the changes
            take effect (or as required by applicable law).
          </P>
          <P>
            <strong>Your continued use of the Service after the effective date of any updated
            Privacy Policy constitutes your acceptance of the revised policy.</strong> If you do
            not agree to the updated policy, you must stop using the Service and may delete your
            account.
          </P>
        </Section>

        {/* ── 23 ── */}
        <Section title="23. Contact Us">
          <P>
            For privacy-related questions, requests, or complaints, please contact our Privacy Team:
          </P>
          <div style={{ background: '#fff', border: '1px solid var(--sazon-border)', borderRadius: 12, padding: '20px 24px', marginTop: 8 }}>
            <p style={{ margin: '0 0 6px', fontWeight: 700, color: 'var(--sazon-burgundy)', fontSize: 16 }}>Spark'd Sazon — Privacy Team</p>
            <p style={{ margin: '0 0 4px', color: 'var(--sazon-cocoa)', fontSize: 15 }}>
              📧 <a href="mailto:privacy@example.com" style={linkStyle}>privacy@example.com</a>
            </p>
            <p style={{ margin: '0 0 4px', color: 'var(--sazon-cocoa)', fontSize: 15 }}>
              🌐 <a href="https://this app" style={linkStyle} target="_blank" rel="noreferrer">this app</a>
            </p>
            <p style={{ margin: '12px 0 0', color: 'var(--sazon-muted)', fontSize: 13, borderTop: '1px solid var(--sazon-surface)', paddingTop: 12 }}>
              We aim to respond to all privacy requests within <strong>30 days</strong>. EEA/UK
              residents who are unsatisfied with our response may escalate to their local data
              protection authority.
            </p>
          </div>

          <div style={{ marginTop: 32, padding: '16px 20px', background: 'var(--sazon-surface)', borderRadius: 10, fontSize: 12, color: 'var(--sazon-muted)', lineHeight: 1.6 }}>
            <strong>Legal Disclaimer:</strong> This Privacy Policy is provided for informational purposes
            and represents a good-faith effort to comply with applicable privacy laws. It does not
            constitute legal advice. Laws vary by jurisdiction and change over time. We recommend
            consulting a qualified attorney for advice specific to your situation.
          </div>
        </Section>

      </div>
    </div>
  );
}

// ── Layout helpers ────────────────────────────────────────────────────────────

const listStyle: React.CSSProperties = {
  paddingLeft: 20, color: 'var(--sazon-cocoa)', lineHeight: 1.9, margin: '0 0 8px',
};

const linkStyle: React.CSSProperties = {
  color: 'var(--sazon-burgundy)', fontWeight: 600, textDecoration: 'underline',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 40 }}>
      <h2 style={{
        fontSize: 17, fontWeight: 700, color: 'var(--sazon-burgundy)',
        borderBottom: '2px solid var(--sazon-gold)', paddingBottom: 8,
        marginBottom: 16, marginTop: 0,
      }}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function SubHeading({ children }: { children: React.ReactNode }) {
  return (
    <p style={{ fontWeight: 700, color: 'var(--sazon-espresso)', marginBottom: 4, marginTop: 16, fontSize: 15 }}>
      {children}
    </p>
  );
}

function P({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <p style={{ color: 'var(--sazon-cocoa)', lineHeight: 1.75, marginTop: 0, marginBottom: 10, ...style }}>
      {children}
    </p>
  );
}

function Callout({ children, color = 'yellow' }: { children: React.ReactNode; color?: 'yellow' | 'red' }) {
  const styles: React.CSSProperties = color === 'red'
    ? { background: '#fff1f2', border: '1px solid #fecaca', color: '#7f1d1d' }
    : { background: '#fefce8', border: '1px solid #fde047', color: '#713f12' };
  return (
    <div style={{ ...styles, borderRadius: 10, padding: '16px 20px', marginBottom: 12, fontSize: 14, lineHeight: 1.7 }}>
      {children}
    </div>
  );
}
