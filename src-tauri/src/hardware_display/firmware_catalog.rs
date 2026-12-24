//! A signed, board-specific release index, separate from the desktop updater.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::PublicKey;
use reqwest::{redirect::Policy, Client, Response, StatusCode, Url};
use semver::Version;
use serde::Serialize;

use super::firmware::release_key;
use plvs_firmware_verifier::{Catalog, Channel, Package, MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES};

const CATALOG_URL: &str =
  "https://raw.githubusercontent.com/SounDoer/PLVS/main/firmware/catalog.json";
const RELEASE_URL: &str = "https://github.com/SounDoer/PLVS/releases/download/";

pub(super) struct Feed {
  pub key: PublicKey,
  catalog: Url,
  releases: Url,
  client: Client,
}

#[derive(Clone)]
pub(super) struct Candidate {
  pub connection_id: u64,
  pub model: String,
  pub version: Version,
  pub digest: [u8; 32],
  pub asset: Url,
}

#[derive(Serialize)]
#[serde(
  tag = "status",
  rename_all = "camelCase",
  rename_all_fields = "camelCase"
)]
pub enum Offer {
  NoRelease,
  UpToDate,
  RequiresPlvs {
    minimum_plvs: String,
  },
  Available {
    id: String,
    model: String,
    version: String,
    notes: String,
    ready: bool,
  },
}

impl Candidate {
  pub fn verify(&self, feed: &Feed, bytes: &[u8]) -> Result<Package, String> {
    Package::verify(
      bytes,
      &feed.key,
      feed.channel(),
      &self.model,
      &self.version,
      &self.digest,
    )
  }

  pub fn id(&self) -> String {
    STANDARD.encode(self.digest)
  }
}

fn release_redirect(url: &Url) -> bool {
  url.scheme() == "https"
    && url.port_or_known_default() == Some(443)
    && url.username().is_empty()
    && url.password().is_none()
    && matches!(
      url.host_str(),
      Some(
        "github.com"
          | "raw.githubusercontent.com"
          | "release-assets.githubusercontent.com"
          | "objects.githubusercontent.com"
      )
    )
}

impl Feed {
  pub fn configured() -> Result<Self, String> {
    #[cfg(feature = "dev-identity")]
    if let Ok(endpoint) = std::env::var("PLVS_DEV_FIRMWARE_CATALOG") {
      let catalog = Url::parse(&endpoint).map_err(|error| error.to_string())?;
      if catalog.scheme() != "http"
        || catalog.host_str() != Some("127.0.0.1")
        || !catalog.username().is_empty()
        || catalog.password().is_some()
      {
        return Err("The development firmware catalog must use local HTTP on 127.0.0.1.".into());
      }
      let encoded = std::env::var("PLVS_DEV_FIRMWARE_PUBLIC_KEY")
        .map_err(|_| "The development firmware public key is missing.")?;
      let releases = catalog
        .join("releases/")
        .map_err(|error| error.to_string())?;
      return Self::new(
        catalog,
        releases,
        plvs_firmware_verifier::firmware_key(&encoded)?,
        Policy::none(),
      );
    }
    Self::new(
      Url::parse(CATALOG_URL).map_err(|e| e.to_string())?,
      Url::parse(RELEASE_URL).map_err(|e| e.to_string())?,
      release_key()?,
      Policy::custom(|attempt| {
        if attempt.previous().len() >= 4 || !release_redirect(attempt.url()) {
          attempt.error("Unexpected firmware download redirect")
        } else {
          attempt.follow()
        }
      }),
    )
  }

  pub(super) fn new(
    catalog: Url,
    releases: Url,
    key: PublicKey,
    redirects: Policy,
  ) -> Result<Self, String> {
    #[expect(
      deprecated,
      reason = "Keep the reviewed ring provider until a post-quantum backend is selected"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut client = Client::builder()
      .redirect(redirects)
      .connect_timeout(Duration::from_secs(8))
      .timeout(Duration::from_secs(30));
    if catalog.scheme() == "http" {
      client = client.no_proxy();
    }
    let client = client.build().map_err(|e| e.to_string())?;
    Ok(Self {
      catalog,
      releases,
      key,
      client,
    })
  }

  pub(super) fn channel(&self) -> Channel {
    #[cfg(feature = "dev-identity")]
    if self.catalog.scheme() == "http" {
      return Channel::Development;
    }
    Channel::Stable
  }

  pub async fn fetch(
    &self,
    candidate: &Candidate,
    progress: impl FnMut(u64),
  ) -> Result<Vec<u8>, String> {
    Self::read_body(
      self.request(candidate.asset.clone()).await?,
      MAX_PACKAGE_BYTES,
      progress,
    )
    .await
  }

  async fn request(&self, url: Url) -> Result<Response, String> {
    self.client.get(url).send().await.map_err(|e| e.to_string())
  }

  async fn read_body(
    mut response: Response,
    limit: usize,
    mut report: impl FnMut(u64),
  ) -> Result<Vec<u8>, String> {
    if !response.status().is_success() {
      return Err(format!(
        "GitHub firmware download returned {}.",
        response.status()
      ));
    }
    if response
      .content_length()
      .is_some_and(|size| size > limit as u64)
    {
      return Err("The firmware download exceeded its size limit.".into());
    }
    let total = response.content_length().filter(|n| *n > 0);
    let mut progress = 0;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
      if chunk.len() > limit - bytes.len() {
        return Err("The firmware download exceeded its size limit.".into());
      }
      bytes.extend_from_slice(&chunk);
      if let Some(total) = total {
        let percent = (100 * bytes.len() as u64 / total).min(99);
        if percent > progress {
          report(percent);
          progress = percent;
        }
      }
    }
    Ok(bytes)
  }

  pub async fn catalog_bytes(&self) -> Result<Option<Vec<u8>>, String> {
    let response = self.request(self.catalog.clone()).await?;
    if response.status() == StatusCode::NOT_FOUND {
      return Ok(None);
    }
    Self::read_body(response, MAX_CATALOG_BYTES, |_| {})
      .await
      .map(Some)
  }

  pub fn resolve(
    &self,
    catalog: &Catalog,
    model: &str,
    current: &str,
    connection_id: u64,
  ) -> Result<(Offer, Option<Candidate>), String> {
    let current = Version::parse(current).map_err(|_| "Invalid current firmware version.")?;
    let plvs = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|e| e.to_string())?;
    self.select(catalog, model, &current, &plvs, connection_id)
  }

  fn select(
    &self,
    catalog: &Catalog,
    model: &str,
    current: &Version,
    plvs: &Version,
    connection_id: u64,
  ) -> Result<(Offer, Option<Candidate>), String> {
    let Some(release) = catalog.get(model) else {
      return Ok((Offer::NoRelease, None));
    };
    if &release.version <= current {
      return Ok((Offer::UpToDate, None));
    }
    if &release.minimum_plvs > plvs {
      return Ok((
        Offer::RequiresPlvs {
          minimum_plvs: release.minimum_plvs.to_string(),
        },
        None,
      ));
    }
    let asset = self
      .releases
      .join(&format!("firmware-v{}/{}", release.version, release.asset))
      .map_err(|e| e.to_string())?;
    let candidate = Candidate {
      connection_id,
      model: model.into(),
      version: release.version.clone(),
      digest: release.digest,
      asset,
    };
    let offer = Offer::Available {
      id: candidate.id(),
      model: model.into(),
      version: release.version.to_string(),
      notes: release.notes.clone(),
      ready: false,
    };
    Ok((offer, Some(candidate)))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{BufRead, BufReader, Write};
  use std::net::TcpListener;

  use super::super::{GUITION_10, GUITION_7};

  fn fixture() -> (PublicKey, Catalog) {
    let data: serde_json::Value = serde_json::from_str(include_str!(
      "../../firmware-verifier/tests/fixtures/release.json"
    ))
    .unwrap();
    let key = plvs_firmware_verifier::firmware_key(data["publicKey"].as_str().unwrap()).unwrap();
    let catalog = Catalog::verify(
      data["catalog"].as_str().unwrap().as_bytes(),
      &key,
      Channel::Stable,
    )
    .unwrap();
    (key, catalog)
  }

  #[tokio::test]
  async fn a_missing_catalog_is_no_release_but_a_missing_package_is_an_error() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = Url::parse(&format!(
      "http://{}/catalog.json",
      listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = std::thread::spawn(move || {
      for stream in listener.incoming().take(2) {
        let mut connection = BufReader::new(stream.unwrap());
        loop {
          let mut header = String::new();
          let read = connection.read_line(&mut header).unwrap();
          if read == 0 || header == "\r\n" {
            break;
          }
        }
        connection
          .get_mut()
          .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
          .unwrap();
      }
    });
    let asset = url
      .join("releases/firmware-v0.7.0/PLVS-guition-jc1060p470c-i-w-y-lcd2-0.7.0.plvsfw")
      .unwrap();
    let feed = Feed::new(url.clone(), asset.clone(), fixture().0, Policy::none()).unwrap();
    assert!(feed.catalog_bytes().await.unwrap().is_none());
    let candidate = Candidate {
      connection_id: 8,
      model: GUITION_7.into(),
      version: Version::new(0, 7, 0),
      digest: [0; 32],
      asset,
    };
    assert!(feed
      .fetch(&candidate, |_| {})
      .await
      .unwrap_err()
      .contains("404"));
    server.join().unwrap();
  }

  #[tokio::test]
  async fn selects_only_the_connected_model_and_requires_a_compatible_desktop() {
    let (key, catalog) = fixture();
    let feed = Feed::new(
      Url::parse(CATALOG_URL).unwrap(),
      Url::parse(RELEASE_URL).unwrap(),
      key,
      Policy::none(),
    )
    .unwrap();
    let desktop = Version::new(0, 28, 0);
    let current = Version::new(0, 6, 0);
    let (_, candidate) = feed
      .select(&catalog, GUITION_7, &current, &desktop, 8)
      .unwrap();
    let candidate = candidate.unwrap();
    assert_eq!(candidate.connection_id, 8);
    assert!(candidate
      .asset
      .path()
      .ends_with("firmware-v0.7.0/PLVS-guition-jc1060p470c-i-w-y-lcd2-0.7.0.plvsfw"));
    assert!(matches!(
      feed
        .select(&catalog, GUITION_10, &current, &desktop, 8)
        .unwrap(),
      (Offer::RequiresPlvs { .. }, None)
    ));
    let (_, large) = feed
      .select(&catalog, GUITION_10, &current, &Version::new(0, 29, 0), 9)
      .unwrap();
    assert!(large
      .unwrap()
      .asset
      .path()
      .ends_with("firmware-v0.7.0/PLVS-guition-jc8012p4a1c-i-w-y-lcd2-0.7.0.plvsfw"));
    assert!(matches!(
      feed
        .select(&catalog, "unknown", &current, &desktop, 8)
        .unwrap(),
      (Offer::NoRelease, None)
    ));
    assert!(matches!(
      feed
        .select(&catalog, GUITION_7, &Version::new(0, 7, 0), &desktop, 8)
        .unwrap(),
      (Offer::UpToDate, None)
    ));
  }

  #[test]
  fn rejects_download_redirects_outside_the_approved_https_hosts() {
    assert!(!release_redirect(
      &Url::parse("https://github.com.example.com/firmware").unwrap()
    ));
    assert!(!release_redirect(
      &Url::parse("http://github.com/firmware").unwrap()
    ));
  }
}
