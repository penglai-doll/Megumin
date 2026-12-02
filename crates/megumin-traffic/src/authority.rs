use megumin_plugin_api::*;
use p256::{
    ecdsa::{DerSignature, SigningKey},
    pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey},
};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, net::IpAddr, path::Path, str::FromStr, sync::Arc, time::Duration};
use tokio_rustls::rustls::{
    ServerConfig,
    pki_types::{CertificateDer, PrivatePkcs8KeyDer},
};
use x509_cert::{
    builder::{Builder, CertificateBuilder, Profile},
    der::{
        Decode, DecodePem, Encode, EncodePem,
        asn1::{Ia5String, OctetString},
        pem::LineEnding,
    },
    ext::pkix::{SubjectAltName, name::GeneralName},
    name::Name,
    serial_number::SerialNumber,
    spki::SubjectPublicKeyInfoOwned,
    time::Validity,
};
#[derive(Serialize, Deserialize)]
pub struct Authority {
    pub pem: String,
    key: String,
}
fn serial() -> Result<SerialNumber> {
    let mut n = [0u8; 16];
    OsRng.fill_bytes(&mut n);
    Ok(SerialNumber::new(&n)?)
}
fn public(key: &SigningKey) -> Result<SubjectPublicKeyInfoOwned> {
    Ok(SubjectPublicKeyInfoOwned::from_der(
        key.verifying_key().to_public_key_der()?.as_bytes(),
    )?)
}
fn issuer() -> Result<Name> {
    Ok(Name::from_str("CN=MEGUMIN Local Test CA")?)
}
impl Authority {
    pub fn load(dir: &Path) -> Result<Self> {
        let path = dir.join("traffic-ca.json");
        match fs::read(&path) {
            Ok(bytes) => return Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        fs::create_dir_all(dir)?;
        let key = SigningKey::random(&mut OsRng);
        let cert = CertificateBuilder::new(
            Profile::Root,
            serial()?,
            Validity::from_now(Duration::from_secs(5 * 365 * 86400))?,
            issuer()?,
            public(&key)?,
            &key,
        )?
        .build::<DerSignature>()?;
        let ca = Self {
            pem: cert.to_pem(LineEnding::LF)?,
            key: key.to_pkcs8_pem(LineEnding::LF)?.to_string(),
        };
        let mut f = tempfile::NamedTempFile::new_in(dir)?;
        f.write_all(&serde_json::to_vec(&ca)?)?;
        f.as_file().sync_all()?;
        match f.persist_noclobber(&path) {
            Ok(_) => Ok(ca),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                Ok(serde_json::from_slice(&fs::read(path)?)?)
            }
            Err(e) => Err(e.error.into()),
        }
    }
    pub fn subject_hash_old(&self) -> Result<String> {
        use md5::{Digest, Md5};
        let cert = x509_cert::Certificate::from_pem(&self.pem)?;
        let digest = Md5::digest(cert.tbs_certificate.subject.to_der()?);
        Ok(format!("{:08x}", u32::from_le_bytes(digest[..4].try_into()?)))
    }
    pub fn tls(&self, host: &str) -> Result<Arc<ServerConfig>> {
        let signing = SigningKey::from_pkcs8_pem(&self.key)?;
        let leaf = SigningKey::random(&mut OsRng);
        let san = match host.trim_matches(['[', ']']).parse::<IpAddr>() {
            Ok(IpAddr::V4(ip)) => GeneralName::IpAddress(OctetString::new(ip.octets())?),
            Ok(IpAddr::V6(ip)) => GeneralName::IpAddress(OctetString::new(ip.octets())?),
            Err(_) => GeneralName::DnsName(Ia5String::new(host)?),
        };
        let mut b = CertificateBuilder::new(
            Profile::Leaf {
                issuer: issuer()?,
                enable_key_agreement: false,
                enable_key_encipherment: false,
            },
            serial()?,
            Validity::from_now(Duration::from_secs(86400))?,
            Name::from_str("CN=MEGUMIN Debug Endpoint")?,
            public(&leaf)?,
            &signing,
        )?;
        b.add_extension(&SubjectAltName(vec![san]))?;
        let cert = b.build::<DerSignature>()?;
        let cfg = ServerConfig::builder_with_provider(Arc::new(rustls_rustcrypto::provider()))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(cert.to_der()?)],
                PrivatePkcs8KeyDer::from(leaf.to_pkcs8_der()?.as_bytes().to_vec()).into(),
            )?;
        Ok(Arc::new(cfg))
    }
}

#[test]
fn old_openssl_subject_hash() {
    let dir = tempfile::tempdir().unwrap();
    let ca = Authority::load(dir.path()).unwrap();
    assert_eq!(ca.subject_hash_old().unwrap(), "4c0ee6a5");
}
