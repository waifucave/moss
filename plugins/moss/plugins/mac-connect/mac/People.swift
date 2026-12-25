import Contacts

let people = CNContactStore()
private let keys: [CNKeyDescriptor] = [CNContactGivenNameKey, CNContactFamilyNameKey, CNContactOrganizationNameKey, CNContactJobTitleKey, CNContactEmailAddressesKey,
    CNContactPhoneNumbersKey, CNContactPostalAddressesKey, CNContactBirthdayKey, CNContactTypeKey].map { $0 as CNKeyDescriptor } + [CNContactFormatter.descriptorForRequiredKeys(for: .fullName)]

private func said(_ c: CNContact) -> [String: Any] {
    var o: [String: Any] = ["id": c.identifier, "name": CNContactFormatter.string(from: c, style: .fullName) ?? c.organizationName]
    if !c.organizationName.isEmpty { o["organisation"] = c.organizationName }
    if !c.jobTitle.isEmpty { o["job"] = c.jobTitle }
    let labelled = { (l: String?, v: String) in ["label": l.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) } ?? "", "value": v] }
    if !c.emailAddresses.isEmpty { o["emails"] = c.emailAddresses.map { labelled($0.label, $0.value as String) } }
    if !c.phoneNumbers.isEmpty { o["phones"] = c.phoneNumbers.map { labelled($0.label, $0.value.stringValue) } }
    if !c.postalAddresses.isEmpty { o["addresses"] = c.postalAddresses.map { labelled($0.label, CNPostalAddressFormatter.string(from: $0.value, style: .mailingAddress).replacingOccurrences(of: "\n", with: ", ")) } }
    if let b = c.birthday, let m = b.month, let d = b.day { o["birthday"] = (b.year.map { String(format: "%04d-", $0) } ?? "") + String(format: "%02d-%02d", m, d) }
    return o
}

let contactCalls: [String: Call] = [
    "contacts.find": { a in
        let q = try a.must("words")
        let by = q.contains("@") ? CNContact.predicateForContacts(matchingEmailAddress: q)
            : q.range(of: #"^[+0-9 ()/.-]{5,}$"#, options: .regularExpression) != nil ? CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: q))
            : CNContact.predicateForContacts(matchingName: q)
        let found = try people.unifiedContacts(matching: by, keysToFetch: keys), most = a.number("most", 20, most: 100)
        return ["contacts": found.prefix(most).map { said($0) }, "more": max(0, found.count - most)]
    },
    "contacts.add": { a in
        let c = CNMutableContact()
        c.givenName = a.text("firstName") ?? ""; c.familyName = a.text("lastName") ?? ""; c.organizationName = a.text("organisation") ?? ""
        if c.givenName.isEmpty && c.familyName.isEmpty && c.organizationName.isEmpty { throw Refused("A contact needs a name.") }
        c.emailAddresses = a.texts("emails").map { CNLabeledValue(label: CNLabelHome, value: $0 as NSString) }
        c.phoneNumbers = a.texts("phones").map { CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: $0)) }
        let save = CNSaveRequest()
        save.add(c, toContainerWithIdentifier: nil)
        try people.execute(save)
        return ["id": c.identifier, "added": true]
    },
]
