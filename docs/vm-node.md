# Virtual machine node

This guide runs a node in a **virtual machine dedicated to sessions**, on a KVM hypervisor
(Proxmox VE, libvirt…) that also runs other things. The VM is a machine of its own for Tryout:
the node uses the `strict` profile, and the hypervisor keeps a session that escapes its
container inside the VM and off your network.

It follows [Production deployment](deployment.md) and only adds what is specific to a VM:
the VM's settings, a firewall outside the VM, and the choice of runtime inside it. One VM runs
many sessions; a VM per session (Kata, Firecracker) is not covered.

```
hypervisor (KVM)
┌──────────────────────────────────────────────────────────────────────────┐
│ your other VMs and services                                              │
│                                                                          │
│   VM tryout-node (strict)                                                │
│   ┌──────────────────────────────────────────────────────────────────┐   │
│   │ Docker: agent :7000    gateway :8080                             │   │
│   │         sessions (gVisor, or runc for desktops)                  │   │
│   └──────────────────────────────────────────────────────────────────┘   │
│                                                                          │
│ hypervisor firewall: in, the agent from the control plane only;          │
│ out, the public Internet only, never the LAN or the hypervisor           │
└──────────────────────────────────────────────────────────────────────────┘
```

The Proxmox example has been followed by hand on Proxmox VE 9 with a Debian 13 VM (amd64): the
firewall checks of [step 2](#2-isolate-its-network), a
desktop session under runc and a terminal session under gVisor on the same node, and the node
back after a reboot. The libvirt example has not been run.

## What the VM protects

A session that escapes its container gets the VM, and root in it at worst: its Docker daemon,
every session it runs, the node's certificate and registry token. The VM's own kernel and the
hypervisor stand between it and the host, and the firewall, which runs on the hypervisor where
the VM cannot change it, stands between it and your network. If that happens, reinstall the
VM.

Inside the VM, the runtime decides how hard that escape is:

- **gVisor** (`runsc`, the default): an escape takes a gVisor flaw and then a Linux one. Sessions
  are isolated from each other as on any `strict` node.
- **runc**: the VM is the boundary. One kernel flaw is enough to leave a container, and every
  session of the VM shares that kernel: an escaped session can watch the others, their screens
  and what their visitors type. In exchange, a desktop costs about half the CPU it costs under
  gVisor ([Performance](performance.md#sizing-a-node)).

See [Choose the runtime](#4-choose-the-runtime) and [Security](security.md#virtual-machine-node).

## Requirements

| Needs | |
|---|---|
| Hypervisor | KVM, with hardware virtualisation; no nested virtualisation (gVisor's default platform runs without it) |
| VM | Dedicated to the node: nothing else runs in it, it holds no secret towards the rest of your infrastructure |
| System | Debian 13 or Ubuntu 24.04 or later, amd64 or arm64; Docker Engine 28 or later, as in [Production deployment](deployment.md#requirements) |
| CPU | The host's CPU model (`host`): the default virtual models hide instruction sets, such as AVX2, that video encoders use |
| Memory | Reserved for the VM, with no ballooning: the node's caps assume the memory is there. Plan for the sessions' limits times `MAX_SESSIONS`, plus 1 GiB for the system |
| Network | A firewall on the hypervisor, outside the VM ([step 2](#2-isolate-its-network)) |
| GPU (optional) | IOMMU on the host, UEFI firmware without Secure Boot in the VM for an unsigned NVIDIA module, the GPU passed through ([GPU](#gpu)) |

## 1. Create the VM

The examples create a VM with 4 cores, 8 GiB of memory and a 40 GiB disk. Adapt the sizes
([Sizing a node](performance.md#sizing-a-node)).

=== "Proxmox VE"

    From Debian's cloud image, with cloud-init creating your user and its SSH key (on the host,
    as root):

    ```bash
    cd /var/lib/vz/import
    wget https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2
    qm create 120 --name tryout-node --ostype l26 --machine q35 \
      --bios ovmf --efidisk0 local-lvm:1,efitype=4m,pre-enrolled-keys=0 \
      --cpu host --cores 4 --memory 8192 --balloon 0 \
      --scsihw virtio-scsi-single \
      --scsi0 local-lvm:0,import-from=/var/lib/vz/import/debian-13-genericcloud-amd64.qcow2 \
      --boot order=scsi0 --serial0 socket \
      --net0 virtio,bridge=vmbr0,firewall=1 --onboot 1 \
      --ide2 local-lvm:cloudinit --ciuser admin --sshkeys ~/.ssh/admin.pub --ipconfig0 ip=dhcp
    qm disk resize 120 scsi0 40G
    ```

    Write the firewall rules of [step 2](#2-isolate-its-network) before `qm start 120`.
    `firewall=1` on the network device is what lets the Proxmox firewall filter the VM;
    `pre-enrolled-keys=0` leaves Secure Boot off. To use Debian's installer instead, replace the
    `--scsi0` and cloud-init lines with `--scsi0 local-lvm:40` and
    `--cdrom local:iso/debian-13-amd64-netinst.iso`.

=== "libvirt"

    Put the VM on a network of its own, so that the host can filter it by its bridge:

    ```bash
    cat > tryout-net.xml <<'EOF'
    <network>
      <name>tryout</name>
      <forward mode='nat'/>
      <bridge name='virbr-tryout'/>
      <ip address='192.168.150.1' netmask='255.255.255.0'>
        <dhcp><range start='192.168.150.10' end='192.168.150.100'/></dhcp>
      </ip>
    </network>
    EOF
    sudo virsh net-define tryout-net.xml
    sudo virsh net-start tryout && sudo virsh net-autostart tryout

    sudo virt-install --name tryout-node --osinfo linux2022 \
      --vcpus 4 --cpu host-passthrough --memory 8192 --memballoon none \
      --disk size=40 --network network=tryout \
      --boot uefi,firmware.feature0.name=secure-boot,firmware.feature0.enabled=no \
      --location https://deb.debian.org/debian/dists/trixie/main/installer-amd64/ \
      --graphics none --extra-args console=ttyS0 --autostart
    ```

    With a NAT network, the VM is reachable from the host only. A control plane elsewhere reaches
    the agent through a VPN or a tunnel, as in [Production deployment](deployment.md#requirements).

With an installer, install the system with SSH and no desktop. If the VM uses a static address in `AGENT_PUBLISH`,
make sure its network is up before Docker starts: on Debian, the interface must be `auto`, not
`allow-hotplug`, in `/etc/network/interfaces`, or the agent fails to bind its address at boot.

## 2. Isolate its network

Treat the VM as the part that may be taken over, and filter its traffic **on the hypervisor**,
where root in the VM cannot change the rules. A firewall inside the VM (the `DOCKER-USER`
chain) is a useful second layer, not a replacement.

| Direction | Allow | Refuse |
|---|---|---|
| In | the control plane to the agent's port (7000); your proxy to the gateway's port (8080), unless a tunnel in the VM carries it; SSH from your admin machine | everything else |
| Out | DNS to one resolver; the public Internet, for image pulls and a tunnel | private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), link-local and cloud metadata (`169.254.0.0/16`), the hypervisor itself |

Sessions have no egress whatever the firewall says; these rules are for a VM that has been
taken over. With global IPv6 on your LAN, add your own prefixes and `fc00::/7` to the refused
destinations.

=== "Proxmox VE"

    Write the VM's rules in `/etc/pve/firewall/120.fw` (the VM id), with your own addresses: here
    the control plane is `10.0.50.5`, your admin machine `10.0.50.20` and the router, which
    serves DHCP and DNS, `10.0.50.1`. Rules apply in order, after the replies to allowed
    connections.

    ```ini
    [OPTIONS]
    enable: 1
    policy_in: DROP
    policy_out: ACCEPT

    [RULES]
    IN ACCEPT -source 10.0.50.5 -p tcp -dport 7000
    IN ACCEPT -source 10.0.50.20 -p tcp -dport 22
    # your proxy, unless a tunnel in the VM carries the gateway:
    # IN ACCEPT -source 10.0.50.30 -p tcp -dport 8080
    OUT ACCEPT -dest 10.0.50.1 -p udp -dport 67
    OUT ACCEPT -dest 10.0.50.1 -p udp -dport 53
    OUT ACCEPT -dest 10.0.50.1 -p tcp -dport 53
    OUT DROP -dest 10.0.0.0/8
    OUT DROP -dest 172.16.0.0/12
    OUT DROP -dest 192.168.0.0/16
    OUT DROP -dest 100.64.0.0/10
    OUT DROP -dest 169.254.0.0/16
    ```

    The VM's rules only apply once the firewall is enabled for the datacenter
    (`enable: 1` under `[OPTIONS]` in `/etc/pve/firewall/cluster.fw`, or Datacenter → Firewall →
    Options). That also enables the host's own firewall, which drops incoming traffic by default
    except the web interface and SSH from the network shown by `pve-firewall localnet`: check it
    before you enable it, or you may lock yourself out.

=== "libvirt"

    Filter the VM's bridge on the host with nftables. The VM keeps DHCP and DNS from libvirt's
    `dnsmasq` on the bridge address, which resolves through the host's resolver, and reaches
    nothing else on the host or the LAN:

    ```
    table inet tryout_vm {}
    delete table inet tryout_vm
    table inet tryout_vm {
      chain input {
        type filter hook input priority filter - 1; policy accept;
        iifname "virbr-tryout" ct state established,related accept
        iifname "virbr-tryout" udp dport 67 accept
        iifname "virbr-tryout" ip daddr 192.168.150.1 meta l4proto { tcp, udp } th dport 53 accept
        iifname "virbr-tryout" drop
      }
      chain forward {
        type filter hook forward priority filter - 1; policy accept;
        iifname "virbr-tryout" ct state established,related accept
        iifname "virbr-tryout" ip daddr {
          10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16
        } drop
      }
    }
    ```

    Load it with `sudo nft -f tryout-vm.nft`; the first two lines make it safe to load again. A
    `drop` in this table is final, whatever libvirt's own tables accept. Load it at boot with a
    unit of its own rather than from Debian's `/etc/nftables.conf`: that file starts with
    `flush ruleset`, which also removes libvirt's rules each time the nftables service restarts.

Check from inside the VM that the Internet answers and that the LAN and the hypervisor do not:
a dropped connection times out (`curl` exits with 28), while an answer, even a refusal (exit
7), means the firewall let it through.

```bash
curl -m 5 -sS -o /dev/null https://ghcr.io && echo "Internet: ok"
for url in http://10.0.50.1 https://10.0.50.2:8006; do    # your router, the hypervisor
  curl -m 5 -sk -o /dev/null "$url"; [ $? -eq 28 ] && echo "$url: dropped" || echo "$url: REACHED"
done
```

## 3. Install the node

Inside the VM, follow [Set up the node](deployment.md#2-set-up-the-node) of the production
guide: Docker, gVisor registered as `runsc`, `deploy/node/` with its certificates and `.env`,
with `NODE_PROFILE=strict`. Set `AGENT_PUBLISH` to the VM's address that the control plane
reaches, the one allowed in the firewall.

## 4. Choose the runtime

| Projects | Runtime in the VM |
|---|---|
| Terminals | gVisor: its cost is negligible for them |
| Desktops without GPU | runc is acceptable: about twice as many sessions, for the risk described [above](#what-the-vm-protects) |
| Desktops with a GPU | gVisor, always: the agent gives a GPU only under `runsc` with nvproxy ([GPU](gpu.md)) |

gVisor is the default and needs nothing more. For runc, add to the node's `.env`:

```bash
ALLOW_RUNC=true
DEFAULT_RUNTIME=runc
```

`ALLOW_RUNC=true` accepts every runtime installed in the VM, not only runc. A project can still
ask for gVisor with `runtime: runsc` in its settings; on a node whose default is runc, a project
with `gpu: true` must set it, or the agent refuses its sessions.

**Separate projects by trust.** Each project runs on one node (its `node` setting), so you can
run two VMs, each a node of the control plane: one with runc for demo desktops that hold nothing
of value, one with gVisor for the rest. A visitor who breaks out of a runc session then only
reaches other demo desktops.

Restart the node and check the runtime it reports:

```bash
docker compose up -d
docker compose logs agent     # "agent listening (mutual TLS)", profile strict, default runtime
```

## GPU

Pass the GPU through to the VM: IOMMU on in the host's firmware and kernel, the GPU bound to
`vfio-pci` on the host, then given to the VM with all its functions, its audio one included
(Proxmox: `qm set 120 --hostpci0 0000:02:00,pcie=1`; libvirt: one `<hostdev>` per function,
`virt-xml tryout-node --add-device --host-device pci_0000_02_00_0`, then the same for
`pci_0000_02_00_1`).
The VM's virtual display stays its primary one. Inside the VM, follow
[GPU desktop sessions](gpu.md) as on a physical node.

The hypervisor cannot show the use of a GPU it has handed over: read it with `nvidia-smi` in the
VM.
